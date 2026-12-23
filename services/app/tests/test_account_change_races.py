"""An account or row that disappears while a request is finishing.

The change is committed by then: the request must report it, and record it
under the account that made it, instead of failing on the row that is gone.
"""
from __future__ import annotations

import json

import pytest
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from wsi_app import admin_helpers
from wsi_app.auth import get_current_user, hash_password
from wsi_app.db import SessionLocal, engine
from wsi_app.models import AuditLog, SlideAttribute, Tour, User

PASSWORD = "correct-password"


@pytest.fixture
def password_admin(db_session, admin_user):
    admin_user.password_hash = hash_password(PASSWORD)
    db_session.commit()
    db_session.refresh(admin_user)
    return admin_user


def _delete_user(user_id: int) -> None:
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM users WHERE id = :id"), {"id": user_id})


def _last_audit(action: str) -> AuditLog:
    with SessionLocal() as db:
        return db.execute(
            select(AuditLog).where(AuditLog.action == action).order_by(AuditLog.id.desc())
        ).scalars().first()


def test_audit_names_an_actor_deleted_since_the_commit(db_session, admin_user, admin_headers):
    from starlette.requests import Request

    request = Request({
        "type": "http",
        "headers": [(b"authorization", admin_headers["Authorization"].encode())],
    })
    with SessionLocal() as db:
        actor = get_current_user(request, db)
        user_id, username = actor.id, actor.username
        db.commit()  # expires the row, as every endpoint's commit does
        _delete_user(user_id)
        admin_helpers.audit(actor, "test.actor_deleted", target="1")
    row = _last_audit("test.actor_deleted")
    assert (row.actor_id, row.actor_username, row.actor_role) == (user_id, username, "admin")


def test_own_rename_answers_when_the_account_is_deleted_right_after(
    client, password_admin, admin_headers, monkeypatch
):
    user_id, new_name = password_admin.id, f"renamed-{password_admin.username}"
    real_commit = Session.commit

    def commit(self):
        real_commit(self)
        with engine.connect() as conn:
            name = conn.execute(
                text("SELECT username FROM users WHERE id = :id"), {"id": user_id}
            ).scalar()
        if name == new_name:
            _delete_user(user_id)

    monkeypatch.setattr(Session, "commit", commit)
    r = client.patch("/api/admin/me", headers=admin_headers,
                     json={"current_password": PASSWORD, "username": new_name})
    assert r.status_code == 200, r.text
    assert (r.json()["id"], r.json()["username"], r.json()["role"]) == (user_id, new_name, "admin")
    assert _last_audit("admin.account.update").actor_username == new_name


def test_saving_the_same_username_is_not_recorded_as_a_change(
    client, password_admin, admin_headers
):
    before = getattr(_last_audit("admin.account.update"), "id", None)
    r = client.patch("/api/admin/me", headers=admin_headers,
                     json={"current_password": PASSWORD, "username": password_admin.username})
    assert r.status_code == 200, r.text
    assert getattr(_last_audit("admin.account.update"), "id", None) == before


@pytest.mark.parametrize("change", ["is_active = 0", "token_version = token_version + 1", "role = 'manager'"])
@pytest.mark.parametrize("endpoint", ["restore/apply", "reset", "mfa/reset"])
def test_reauth_does_not_outlive_the_account_it_checked(
    client, db_session, password_admin, instructor_user, admin_headers, monkeypatch, endpoint, change
):
    """Suspended, signed out or demoted during the password hash: refused."""
    from wsi_app.routers import admin_auth

    instructor_user.totp_secret_enc = "sealed"
    db_session.commit()
    admin_id, member_id = password_admin.id, instructor_user.id
    real = admin_auth.verify_password

    def verify(pw, pw_hash):
        ok = real(pw, pw_hash)
        with engine.begin() as conn:
            conn.execute(text(f"UPDATE users SET {change} WHERE id = :id"), {"id": admin_id})
        return ok

    monkeypatch.setattr(admin_auth, "verify_password", verify)
    path, body = {
        "restore/apply": ("restore/apply", {
            "stage_id": "stage-000000000000", "confirm_text": "RESTORE", "password": PASSWORD}),
        "reset": ("reset", {"confirm_text": "RESET", "password": PASSWORD}),
        "mfa/reset": (f"users/{member_id}/mfa/reset", {"current_password": PASSWORD}),
    }[endpoint]
    r = client.post(f"/api/admin/{path}", headers=admin_headers, json=body)
    assert r.status_code == 401 and r.json()["detail"] == "Invalid token", r.text
    db_session.expire_all()
    assert db_session.get(User, member_id).totp_secret_enc == "sealed"


def test_bulk_attribute_added_by_another_request_is_a_conflict(
    client, manager_headers, db_session, slide, monkeypatch
):
    from wsi_app.routers import admin_slides

    slide_id = slide.id
    real = admin_slides.apply_slide_attribute_delta

    def apply(s, key, values, mode):
        changed = real(s, key, values, mode)
        with SessionLocal() as other:
            other.add(SlideAttribute(slide_id=slide_id, key=key, value=values[0]))
            other.commit()
        return changed

    monkeypatch.setattr(admin_slides, "apply_slide_attribute_delta", apply)
    r = client.post("/api/admin/slides/bulk/attributes", headers=manager_headers,
                    json={"slide_ids": [slide_id], "key": "stain", "values": ["HE"], "mode": "add"})
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == "adminDash.apiErr.slideConflict"


def test_reorder_of_an_empty_tour_deleted_meanwhile(
    client, instructor_headers, db_session, slide, monkeypatch
):
    tour = Tour(title="Empty", slide_id=slide.id, public_id="emptytour000000000001")
    db_session.add(tour)
    db_session.commit()
    tour_id, revision = tour.id, tour.revision
    real_rollback = Session.rollback

    def rollback(self):
        real_rollback(self)
        with engine.begin() as conn:
            conn.execute(text("DELETE FROM tours WHERE id = :id"), {"id": tour_id})

    monkeypatch.setattr(Session, "rollback", rollback)
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/reorder", headers=instructor_headers,
                     json={"step_ids": []})
    assert r.status_code == 200, r.text
    assert r.json() == {"ok": True, "count": 0, "revision": revision}


def test_clearing_the_restore_result_is_recorded(client, admin_headers, admin_user):
    from pathlib import Path

    from wsi_app.config import settings

    result = Path(settings.restore_result_path)
    result.unlink(missing_ok=True)
    before = getattr(_last_audit("restore.result.clear"), "id", None)
    assert client.delete("/api/admin/restore/result", headers=admin_headers).status_code == 200
    assert getattr(_last_audit("restore.result.clear"), "id", None) == before  # nothing to clear

    result.parent.mkdir(parents=True, exist_ok=True)
    result.write_text(json.dumps({"ok": False}))
    assert client.delete("/api/admin/restore/result", headers=admin_headers).status_code == 200
    assert not result.exists()
    assert _last_audit("restore.result.clear").actor_id == admin_user.id
