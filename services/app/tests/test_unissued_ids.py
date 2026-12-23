"""An id no row has costs a request nothing but its answer.

The slide and tour writes serialise on a per-id lock, which leaves a file under
``data_dir/locks`` and an entry in this worker's lock map. Neither is ever
collected, so a caller naming ids that were never issued must not create them:
500 made-up ids per bulk request would otherwise fill the volume's inodes.
"""
from __future__ import annotations

import os

import pytest

from wsi_app import admin_helpers
from wsi_app.config import settings

UNISSUED = 9_000_000_001
TOO_LARGE = 2**63


def _locks() -> set[str]:
    try:
        return set(os.listdir(os.path.join(settings.data_dir, "locks")))
    except FileNotFoundError:
        return set()


@pytest.fixture
def no_new_locks():
    files = _locks()
    slides, tours = set(admin_helpers._SLIDE_LOCKS), set(admin_helpers._TOUR_ASSET_LOCKS)
    yield
    assert _locks() == files
    assert set(admin_helpers._SLIDE_LOCKS) == slides
    assert set(admin_helpers._TOUR_ASSET_LOCKS) == tours


def test_bulk_slide_writes(client, instructor_headers, manager_headers, no_new_locks):
    r = client.post("/api/admin/slides/bulk/publish", headers=instructor_headers,
                    json={"slide_ids": [UNISSUED], "publish": True})
    assert r.status_code == 200, r.text
    assert [(x["slide_id"], x["ok"], x["error"]) for x in r.json()["results"]] == [
        (UNISSUED, False, "not_found"),
    ]
    r = client.post("/api/admin/slides/bulk/delete", headers=manager_headers,
                    json={"slide_ids": [UNISSUED]})
    assert r.status_code == 200, r.text
    assert r.json()["not_found"] == [UNISSUED] and r.json()["failed"] == []


@pytest.mark.parametrize("slide_id", [0, UNISSUED, TOO_LARGE])
def test_single_slide_writes(client, manager_headers, no_new_locks, slide_id):
    r = client.post(f"/api/admin/slides/{slide_id}/publish", headers=manager_headers,
                    data={"publish": "1"})
    assert r.status_code == 404, r.text
    assert client.delete(f"/api/admin/slides/{slide_id}", headers=manager_headers).status_code == 404


def test_tour_deletes(client, instructor_headers, no_new_locks):
    for tour_id in (0, UNISSUED, TOO_LARGE):
        r = client.delete(f"/api/admin/tours/{tour_id}", headers=instructor_headers)
        assert r.status_code == 404, r.text
    r = client.post("/api/admin/tours/bulk/delete", headers=instructor_headers,
                    json={"tour_ids": [UNISSUED]})
    assert r.status_code == 200, r.text
    assert r.json()["not_found"] == [UNISSUED] and r.json()["failed"] == []


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("slides/bulk/delete", {"slide_ids": [TOO_LARGE]}),
        ("slides/bulk/publish", {"slide_ids": [TOO_LARGE], "publish": False}),
        ("slides/bulk/attributes",
         {"slide_ids": [TOO_LARGE], "key": "stain", "values": ["HE"], "mode": "add"}),
        ("tours/bulk/delete", {"tour_ids": [TOO_LARGE]}),
        ("tours/bulk/visibility", {"tours": [{"id": TOO_LARGE}], "visibility": "draft"}),
    ],
)
def test_bulk_id_beyond_the_database_range_is_refused(
    client, manager_headers, no_new_locks, caplog, path, body
):
    with caplog.at_level("WARNING"):
        r = client.post(f"/api/admin/{path}", headers=manager_headers, json=body)
    assert r.status_code == 422, r.text
    # Refused with the request, not by a traceback per id.
    assert not [rec for rec in caplog.records if rec.name.startswith("wsi_app")]


def test_export_of_an_id_beyond_the_database_range_is_refused(client, admin_headers, caplog):
    with caplog.at_level("WARNING"):
        r = client.post("/api/admin/slides/export", headers=admin_headers,
                        json={"slide_ids": [TOO_LARGE]})
    assert r.status_code == 422, r.text
    assert not [rec for rec in caplog.records if rec.name.startswith("wsi_app")]
