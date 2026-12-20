"""Annotation groups, the line / bracket shape kinds, the batch append behind
"Copy to next step", and the guard that keeps an outdated editor tab from
rewriting what it doesn't understand."""
from __future__ import annotations

import pytest

from wsi_app.models import Step, StepPin, StepShape
from wsi_app.routers import admin_tours
from wsi_app.routers.admin_tours import EDITOR_FORMAT_HEADER, TOUR_EDITOR_FORMAT
from wsi_app.schemas import _MAX_STEP_PINS, _MAX_STEP_SHAPES

EDITOR_OUTDATED = "adminTour.apiErr.editorOutdated"
ANNOTATION_LIMIT = "adminTour.apiErr.annotationLimit"
POINT_BUDGET = "adminTour.apiErr.pointBudget"
TOUR_POINT_BUDGET = "adminTour.apiErr.tourPointBudget"


def _make_tour(client, headers, slide) -> int:
    r = client.post(f"/api/admin/slides/{slide.id}/tours", data={"title": "T"}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _add_step(client, headers, tour_id, order, **extra):
    data = {
        "order": str(order), "center_x": "10", "center_y": "10",
        "fov_um_w": "100", "fov_um_h": "100", **extra,
    }
    r = client.post(f"/api/admin/tours/{tour_id}/steps", data=data, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _step(client, headers, tour_id, step_id) -> dict:
    r = client.get(f"/api/admin/tours/{tour_id}", headers=headers)
    assert r.status_code == 200, r.text
    return next(s for s in r.json()["steps"] if s["id"] == step_id)


def _pin(pin_id="", **extra):
    return {"id": pin_id, "x": 1.0, "y": 2.0, **extra}


def _rect(shape_id="", **extra):
    return {"id": shape_id, "kind": "rect", "x": 0.0, "y": 0.0, "w": 5.0, "h": 5.0, **extra}


def _line(shape_id="", **extra):
    return {
        "id": shape_id, "kind": "line", "x": 0.0, "y": 0.0, "w": 10.0, "h": 1.0,
        "points": [{"x": 0.0, "y": 0.0}, {"x": 10.0, "y": 0.0}], **extra,
    }


def _bracket(shape_id="", **extra):
    return {
        "id": shape_id, "kind": "bracket", "x": 0.0, "y": 0.0, "w": 2.0, "h": 10.0,
        "points": [{"x": 2.0, "y": 0.0}, {"x": 0.0, "y": 0.0}, {"x": 0.0, "y": 10.0}, {"x": 2.0, "y": 10.0}],
        **extra,
    }


@pytest.fixture
def editor(admin_headers) -> dict:
    """Headers of a current editor."""
    return {**admin_headers, EDITOR_FORMAT_HEADER: str(TOUR_EDITOR_FORMAT)}


@pytest.fixture
def two_steps(client, admin_headers, slide):
    tour_id = _make_tour(client, admin_headers, slide)
    return tour_id, [_add_step(client, admin_headers, tour_id, o) for o in (1, 2)]


# ---------------------------------------------------------------------------
# group_id and the new kinds through the step PATCH
# ---------------------------------------------------------------------------
def test_group_ids_and_new_kinds_round_trip(client, editor, two_steps):
    tour_id, (s1, _s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={
        "pins": [_pin("p1", group_id="g1")],
        "shapes_l0": [_line("l1", group_id="g1"), _bracket("b1"), _rect("r1")],
    }, headers=editor)
    assert r.status_code == 200, r.text
    st = _step(client, editor, tour_id, s1)
    assert [p["group_id"] for p in st["pins"]] == ["g1"]
    shapes = {sh["id"]: sh for sh in st["shapes_l0"]}
    assert shapes["l1"]["kind"] == "line" and shapes["l1"]["group_id"] == "g1"
    assert shapes["l1"]["points"] == [{"x": 0.0, "y": 0.0}, {"x": 10.0, "y": 0.0}]
    assert shapes["b1"]["kind"] == "bracket" and len(shapes["b1"]["points"]) == 4
    assert shapes["b1"]["group_id"] == "" and shapes["r1"]["group_id"] == ""


def test_tour_reads_splice_the_same_step_as_the_plain_serializer(client, editor, two_steps, db_session):
    """Tour reads render steps through _step_json, which splices the stored
    vertices in rather than decoding them: it must still say what
    step_to_out says, group ids and the new kinds included."""
    import json

    from wsi_app._serializers import _step_json, step_to_out
    from wsi_app.models import Step

    tour_id, (s1, _s2) = two_steps
    client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={
        "pins": [_pin("p1", group_id="g1")],
        "shapes_l0": [_line("l1", group_id="g1"), _bracket("b1"), _rect("r1")],
    }, headers=editor)
    db_session.expire_all()
    step = db_session.get(Step, s1)
    assert json.loads(_step_json(step)) == step_to_out(step)


def test_a_step_without_groups_reads_empty_group_ids(client, admin_headers, two_steps):
    tour_id, (s1, _s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={
        "pins": [_pin("p1")], "shapes_l0": [_rect("r1")],
    }, headers=admin_headers)
    assert r.status_code == 200, r.text
    st = _step(client, admin_headers, tour_id, s1)
    assert st["pins"][0]["group_id"] == "" and st["shapes_l0"][0]["group_id"] == ""


@pytest.mark.parametrize("bad", ["g" * 65, "a\nb"])
def test_bad_group_ids_are_refused(client, editor, two_steps, bad):
    tour_id, (s1, _s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"pins": [_pin("p1", group_id=bad)]},
                     headers=editor)
    assert r.status_code == 422, r.text


@pytest.mark.parametrize("shape", [
    {**_line(), "points": [{"x": 0.0, "y": 0.0}]},
    {**_line(), "points": [{"x": 0.0, "y": 0.0}, {"x": 1.0, "y": 1.0}, {"x": 2.0, "y": 2.0}]},
    {**_bracket(), "points": _bracket()["points"][:3]},
    {**_bracket(), "points": []},
])
def test_lines_and_brackets_need_their_exact_vertices(client, editor, two_steps, shape):
    tour_id, (s1, _s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"shapes_l0": [{**shape, "id": "x"}]},
                     headers=editor)
    assert r.status_code == 422, r.text


def test_line_and_bracket_vertices_count_toward_the_stored_points(client, editor, two_steps, db_session):
    tour_id, (s1, _s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"shapes_l0": [_line("l1"), _bracket("b1")]},
                     headers=editor)
    assert r.status_code == 200, r.text
    from wsi_app.routers.admin_tours import _stored_point_counts
    assert _stored_point_counts(db_session, tour_id, s1) == (6, 6)


# ---------------------------------------------------------------------------
# batch append ("Copy to next step")
# ---------------------------------------------------------------------------
def _batch(client, headers, tour_id, step_id, pins=(), shapes=()):
    return client.post(f"/api/admin/tours/{tour_id}/steps/{step_id}/annotations",
                       json={"pins": list(pins), "shapes": list(shapes)}, headers=headers)


def test_batch_appends_everything_in_one_write(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    r = _batch(client, editor, tour_id, s2, pins=[_pin("p1")], shapes=[_rect("r1"), _line("l1")])
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["pins"] == ["p1"] and body["shapes"] == ["r1", "l1"]
    assert body["revision"] == 1
    assert sorted(sh["id"] for sh in body["step"]["shapes_l0"]) == ["l1", "r1"]
    assert body["step"] == _step(client, editor, tour_id, s2)


def test_batch_remints_ids_the_step_already_uses(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    assert _batch(client, editor, tour_id, s2, pins=[_pin("p1")]).status_code == 200
    r = _batch(client, editor, tour_id, s2, pins=[_pin("p1"), _pin("p1"), _pin("")])
    assert r.status_code == 200, r.text
    ids = r.json()["pins"]
    assert len(set(ids)) == 3 and "p1" not in ids
    assert all(i.startswith("pin-") for i in ids)


def test_batch_makes_each_copy_of_a_group_a_group_of_its_own(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    group = [_line("l1", group_id="g"), _bracket("b1", group_id="g")]
    for _ in range(2):
        assert _batch(client, editor, tour_id, s2, shapes=group).status_code == 200
    shapes = _step(client, editor, tour_id, s2)["shapes_l0"]
    groups = [sh["group_id"] for sh in shapes]
    assert len(groups) == 4 and "" not in groups and "g" not in groups
    assert groups[0] == groups[1] and groups[2] == groups[3] and groups[0] != groups[2]


def test_batch_keeps_a_group_across_pins_and_shapes(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    r = _batch(client, editor, tour_id, s2, pins=[_pin("p1", group_id="g")], shapes=[_rect("r1", group_id="g")])
    assert r.status_code == 200, r.text
    st = r.json()["step"]
    assert st["pins"][0]["group_id"] == st["shapes_l0"][0]["group_id"] != ""


def test_batch_appends_a_lone_group_member_ungrouped(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    r = _batch(client, editor, tour_id, s2, shapes=[_rect("r1", group_id="g"), _rect("r2")])
    assert r.status_code == 200, r.text
    assert [sh["group_id"] for sh in r.json()["step"]["shapes_l0"]] == ["", ""]


def test_batch_over_the_cap_appends_nothing(client, editor, two_steps, db_session):
    tour_id, (_s1, s2) = two_steps
    db_session.add_all(StepPin(pin_id=f"p{i}", step_id=s2) for i in range(_MAX_STEP_PINS - 1))
    db_session.commit()
    r = _batch(client, editor, tour_id, s2, pins=[_pin("a"), _pin("b")], shapes=[_rect("r1")])
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == ANNOTATION_LIMIT
    db_session.expire_all()
    assert db_session.query(StepShape).filter_by(step_id=s2).count() == 0
    assert db_session.query(StepPin).filter_by(step_id=s2).count() == _MAX_STEP_PINS - 1


def test_batch_over_the_shape_cap_appends_nothing(client, editor, two_steps, db_session):
    tour_id, (_s1, s2) = two_steps
    db_session.add_all(StepShape(shape_id=f"s{i}", step_id=s2) for i in range(_MAX_STEP_SHAPES - 1))
    db_session.commit()
    revision = db_session.get(Step, s2).revision
    r = _batch(client, editor, tour_id, s2, pins=[_pin("a")], shapes=[_rect("r1"), _rect("r2")])
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == ANNOTATION_LIMIT
    db_session.expire_all()
    assert db_session.query(StepPin).filter_by(step_id=s2).count() == 0
    assert db_session.query(StepShape).filter_by(step_id=s2).count() == _MAX_STEP_SHAPES - 1
    assert db_session.get(Step, s2).revision == revision


def test_batch_bigger_than_a_step_is_refused_as_it_is_read(client, editor, two_steps, db_session):
    """More items than a step may hold, in one body: 422 from the body's own
    bounds (``AnnotationBatchIn``), before the step is looked at."""
    tour_id, (_s1, s2) = two_steps
    for pins, shapes in (([_pin(f"p{i}") for i in range(_MAX_STEP_PINS + 1)], []),
                         ([], [_rect(f"r{i}") for i in range(_MAX_STEP_SHAPES + 1)])):
        r = _batch(client, editor, tour_id, s2, pins=pins, shapes=shapes)
        assert r.status_code == 422, r.text
        assert r.json()["detail"][0]["type"] == "too_long"
    db_session.expire_all()
    assert db_session.query(StepPin).filter_by(step_id=s2).count() == 0
    assert db_session.query(StepShape).filter_by(step_id=s2).count() == 0


def test_batch_over_the_step_point_budget_appends_nothing(client, editor, two_steps, db_session, monkeypatch):
    tour_id, (_s1, s2) = two_steps
    monkeypatch.setattr(admin_tours, "_MAX_STEP_FREEHAND_POINTS", 6)
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s2}", json={"shapes_l0": [_bracket("b1")]},
                     headers=editor)
    assert r.status_code == 200, r.text
    revision = db_session.get(Step, s2).revision
    r = _batch(client, editor, tour_id, s2, pins=[_pin("p1")], shapes=[_bracket("b2")])
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == POINT_BUDGET
    db_session.expire_all()
    assert [sh["id"] for sh in _step(client, editor, tour_id, s2)["shapes_l0"]] == ["b1"]
    assert db_session.query(StepPin).filter_by(step_id=s2).count() == 0
    assert db_session.get(Step, s2).revision == revision


def test_batch_over_the_tour_point_budget_appends_nothing(client, editor, two_steps, db_session, monkeypatch):
    tour_id, (s1, s2) = two_steps
    monkeypatch.setattr(admin_tours, "_MAX_TOUR_FREEHAND_POINTS", 6)
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"shapes_l0": [_bracket("b1")]},
                     headers=editor)
    assert r.status_code == 200, r.text
    revision = db_session.get(Step, s2).revision
    # Within the step's own budget, but the tour's other step already holds
    # four of its six points.
    r = _batch(client, editor, tour_id, s2, pins=[_pin("p1")], shapes=[_bracket("b2")])
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == TOUR_POINT_BUDGET
    db_session.expire_all()
    assert _step(client, editor, tour_id, s2)["shapes_l0"] == []
    assert db_session.query(StepPin).filter_by(step_id=s2).count() == 0
    assert db_session.get(Step, s2).revision == revision


def test_batch_with_nothing_to_append_is_refused(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    assert _batch(client, editor, tour_id, s2).status_code == 422


def test_batch_to_a_step_of_another_tour_is_404(client, editor, two_steps, slide, admin_headers):
    tour_id, (_s1, s2) = two_steps
    other = _make_tour(client, admin_headers, slide)
    assert _batch(client, editor, other, s2, pins=[_pin("p")]).status_code == 404


def test_single_append_drops_the_group(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    r = client.post(f"/api/admin/tours/{tour_id}/steps/{s2}/shapes", json=_line("l1", group_id="g"),
                    headers=editor)
    assert r.status_code == 200, r.text
    assert r.json()["step"]["shapes_l0"][0]["group_id"] == ""
    assert r.json()["step"]["shapes_l0"][0]["kind"] == "line"


def test_single_pin_append_drops_the_group(client, editor, two_steps):
    tour_id, (_s1, s2) = two_steps
    r = client.post(f"/api/admin/tours/{tour_id}/steps/{s2}/pins", json=_pin("p1", group_id="g"),
                    headers=editor)
    assert r.status_code == 200, r.text
    assert [p["group_id"] for p in r.json()["step"]["pins"]] == [""]


# ---------------------------------------------------------------------------
# outdated editors
# ---------------------------------------------------------------------------
@pytest.fixture
def tour_with_a_group(client, editor, two_steps):
    tour_id, (s1, s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={
        "shapes_l0": [_rect("r1", group_id="g"), _rect("r2", group_id="g")],
    }, headers=editor)
    assert r.status_code == 200, r.text
    return tour_id, (s1, s2)


def test_an_editor_naming_an_older_format_is_refused(client, admin_headers, two_steps):
    tour_id, (s1, _s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"pins": []},
                     headers={**admin_headers, EDITOR_FORMAT_HEADER: "1"})
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == EDITOR_OUTDATED


def test_an_editor_without_the_header_works_until_the_tour_uses_groups(client, admin_headers, two_steps):
    tour_id, (s1, s2) = two_steps
    url = f"/api/admin/tours/{tour_id}/steps/{s1}"
    assert client.patch(url, json={"shapes_l0": [_rect("r1")]}, headers=admin_headers).status_code == 200
    # Lines are new too: once one is stored, an editor without the header would
    # turn it into a rectangle.
    current = {**admin_headers, EDITOR_FORMAT_HEADER: str(TOUR_EDITOR_FORMAT)}
    assert client.patch(f"/api/admin/tours/{tour_id}/steps/{s2}", json={"shapes_l0": [_line("l1")]},
                        headers=current).status_code == 200
    r = client.patch(url, json={"shapes_l0": [_rect("r1")]}, headers=admin_headers)
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == EDITOR_OUTDATED


def test_a_group_of_pins_alone_also_turns_away_an_editor_without_the_header(
    client, admin_headers, editor, two_steps,
):
    tour_id, (s1, s2) = two_steps
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s2}", json={
        "pins": [_pin("p1", group_id="g"), _pin("p2", group_id="g")],
    }, headers=editor)
    assert r.status_code == 200, r.text
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"pins": [_pin("p3")]}, headers=admin_headers)
    assert r.status_code == 409, r.text
    assert r.json()["detail"]["code"] == EDITOR_OUTDATED


@pytest.mark.parametrize("write", ["patch", "create", "append_pin", "append_shape", "batch"])
def test_every_annotation_write_refuses_an_outdated_editor_on_a_grouped_tour(
    client, admin_headers, editor, tour_with_a_group, write,
):
    tour_id, (s1, s2) = tour_with_a_group
    for headers, ok in ((admin_headers, False), (editor, True)):
        if write == "patch":
            r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s2}", json={"pins": [_pin("p1")]}, headers=headers)
        elif write == "create":
            r = client.post(f"/api/admin/tours/{tour_id}/steps", data={
                "order": "9" if ok else "8", "center_x": "1", "center_y": "1", "fov_um_w": "10", "fov_um_h": "10",
                "pins": '[{"id": "p1", "x": 1, "y": 1}]',
            }, headers=headers)
        elif write == "append_pin":
            r = client.post(f"/api/admin/tours/{tour_id}/steps/{s2}/pins", json=_pin(), headers=headers)
        elif write == "append_shape":
            r = client.post(f"/api/admin/tours/{tour_id}/steps/{s2}/shapes", json=_rect(), headers=headers)
        else:
            r = _batch(client, headers, tour_id, s2, pins=[_pin()])
        if ok:
            assert r.status_code == 200, r.text
        else:
            assert r.status_code == 409, r.text
            assert r.json()["detail"]["code"] == EDITOR_OUTDATED


def test_writes_without_annotations_pass_an_outdated_editor(client, admin_headers, tour_with_a_group):
    tour_id, (s1, _s2) = tour_with_a_group
    # A label-only PATCH can't lose a group, nor can a step added from the view.
    r = client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"label": "renamed"}, headers=admin_headers)
    assert r.status_code == 200, r.text
    r = client.post(f"/api/admin/tours/{tour_id}/steps", data={
        "order": "5", "center_x": "1", "center_y": "1", "fov_um_w": "10", "fov_um_h": "10",
    }, headers=admin_headers)
    assert r.status_code == 200, r.text


def test_the_stored_group_survives_a_refused_write(client, admin_headers, tour_with_a_group):
    tour_id, (s1, _s2) = tour_with_a_group
    client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={"shapes_l0": []}, headers=admin_headers)
    shapes = _step(client, admin_headers, tour_id, s1)["shapes_l0"]
    assert [sh["group_id"] for sh in shapes] == ["g", "g"]


# ---------------------------------------------------------------------------
# tour duplicate
# ---------------------------------------------------------------------------
def test_duplicating_a_tour_keeps_its_groups_and_kinds(client, editor, tour_with_a_group):
    tour_id, (s1, _s2) = tour_with_a_group
    client.patch(f"/api/admin/tours/{tour_id}/steps/{s1}", json={
        "shapes_l0": [_line("l1", group_id="g"), _bracket("b1", group_id="g")],
    }, headers=editor)
    r = client.post(f"/api/admin/tours/{tour_id}/duplicate", headers=editor)
    assert r.status_code == 200, r.text
    new_id = r.json()["id"]
    steps = client.get(f"/api/admin/tours/{new_id}", headers=editor).json()["steps"]
    first = min(steps, key=lambda s: s["order"])
    assert [(sh["kind"], sh["group_id"]) for sh in first["shapes_l0"]] == [("line", "g"), ("bracket", "g")]


# ---------------------------------------------------------------------------
# schema
# ---------------------------------------------------------------------------
@pytest.mark.parametrize("model", [StepPin, StepShape])
def test_group_id_column_is_added_not_null_and_empty(model):
    """Migration 7 transforms nothing: the reconciler's ADD COLUMN must give
    existing rows '' (ungrouped) and the column NOT NULL, as on a fresh DB."""
    import sqlite3

    from wsi_app.main import _column_add_clause

    clause = _column_add_clause(model.__table__.c.group_id)
    assert clause == "\"group_id\" VARCHAR(64) DEFAULT '' NOT NULL"
    db = sqlite3.connect(":memory:")
    db.execute("CREATE TABLE legacy (id INTEGER PRIMARY KEY)")
    db.execute("INSERT INTO legacy (id) VALUES (1)")
    db.execute(f"ALTER TABLE legacy ADD COLUMN {clause}")
    assert list(db.execute("SELECT group_id FROM legacy")) == [("",)]


def test_schema_version_moves_to_7():
    from wsi_app import migrations
    from wsi_app.slide_transfer import MIN_BUNDLE_SCHEMA_VERSION

    assert migrations.CURRENT_SCHEMA_VERSION == 7
    # Older bundles carry no groups and no lines, and still import.
    assert MIN_BUNDLE_SCHEMA_VERSION == 5
