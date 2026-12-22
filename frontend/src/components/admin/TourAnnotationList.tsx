import React from 'react'
import type { PinItem, PinShape, Shape, ShapeKind, ShapeLabelPosition } from '../../lib/api'
import { useI18n } from '../../lib/i18n'
import {
  PIN_COLORS,
  PIN_COLOR_ORDER,
  PIN_SHAPES,
  contrastTextColor,
  normalizeRotationDeg,
  resolvePinColor,
} from '../../lib/tourPins'
import {
  SHAPE_KINDS,
  SHAPE_LABEL_POSITIONS,
  freehandBounds,
  normalizeShapeKind,
  normalizeShapeLabelPosition,
  resolveShapeColor,
} from '../../lib/tourShapes'
import type { LayerMove } from '../../lib/tourLayers'
import {
  annotationKey,
  annotationRows,
  existingKeys,
  expandKeys,
  groupKey,
  openGroupId,
  removeAnnotations,
  type AnnotationRow,
  type GroupRow,
  type ItemRow,
} from '../../lib/tourAnnotationList'
import {
  groupSummary,
  groupTogether,
  leaveGroup,
  moveBlock,
  normalizeGroups,
  recolorGroup,
  ungroup,
  type Block,
} from '../../lib/tourGroups'
import {
  BRACKET_ARM_MAX,
  BRACKET_ARM_MIN,
  bracketArmRatio,
  flipBracket,
  spineLengthUm,
  withArmRatio,
} from '../../lib/tourBracket'
import { formatLengthUm, type PixelSize } from '../../lib/scalebar'
import type { EditState } from '../../lib/tourEditHelpers'
import { ColorDraftContext } from './colorDraft'

type T = (key: any, vars?: any) => string

export interface AnnotationListProps {
  editState: EditState
  setEditState: React.Dispatch<React.SetStateAction<EditState | null>>
  hasNext: boolean
  addingPin: boolean
  setAddingPin: (v: boolean) => void
  pendingPinShape: PinShape | null
  setPendingPinShape: (v: PinShape | null) => void
  addingShape: ShapeKind | null
  setAddingShape: (v: ShapeKind | null) => void
  cancelDraft: () => void
  // The rows (row keys) the next drag on the slide moves, or null when their
  // Move button is off. The drag's end turns it off again.
  movingKeys: readonly string[] | null
  setMovingKeys: (keys: readonly string[] | null) => void
  // Rows ticked for a bulk action (annotationKey form). Kept by the editor so
  // the canvas can outline them too.
  selectedKeys: readonly string[]
  setSelectedKeys: (keys: string[]) => void
  // The one row whose details are open, or null. Kept by the editor so a
  // newly placed annotation can open itself.
  openKey: string | null
  setOpenKey: (key: string | null) => void
  // Append copies of these annotations (row keys: a group's stands for its
  // members) to the next step.
  onCopyToNext: (keys: string[]) => void
  // The group new annotations join as they are placed ("Draw into this
  // group"), or null. Kept by the editor, which places them.
  drawIntoGroup: string | null
  setDrawIntoGroup: (groupId: string | null) => void
  // µm per level-0 pixel on each axis, for the length of a line or bracket;
  // estimated when the slide records no pixel size.
  pixelSize: PixelSize
  lengthEstimated: boolean
  // The row under the pointer (a row key, or a group member's key), or null
  // once it leaves: the canvas makes that annotation glow.
  onHoverKey?: (key: string | null) => void
  // Bumped each time the editor asks for the open row again (an annotation
  // picked on the canvas), so it is brought into view, and its section
  // unfolded, even when it was open already.
  revealNonce?: number
}

// Accept CSS hex literals in 3/4/6/8 digit forms; the 4/8 digit forms
// carry an alpha channel (e.g. #11223344, #abcd) which the renderer
// passes through as opaque CSS. The native <input type="color"> picker
// doesn't surface alpha, but power users still get the alpha-hex flow
// via the text field in the annotation's details.
function isHexColor(v: string): boolean {
  return /^#([0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v.trim())
}

// Unicode glyphs used as compact kind icons in the list and its tools.
const PIN_SHAPE_ICON: Record<PinShape, string> = { pin: '◆', circle: '●', arrow: '➤' }
const SHAPE_KIND_ICON: Record<ShapeKind, string> = { rect: '▭', circle: '○', freehand: '〜', line: '╱', bracket: '[' }

// The colour picker of a group in mixed colours: a value nobody picks on
// purpose (a grey one step off), under a face in four of the presets.
const MIXED_PICKER_VALUE = '#7f7f80'
const MIXED_SWATCH = `linear-gradient(135deg, ${PIN_COLORS.red} 0 25%, ${PIN_COLORS.yellow} 25% 50%, ${PIN_COLORS.green} 50% 75%, ${PIN_COLORS.blue} 75% 100%)`

const smallBtn: React.CSSProperties = { fontSize: 11, lineHeight: 1, padding: '3px 6px' }

// A tool or a Move button while its canvas mode is armed.
const pressedStyle = (on: boolean): React.CSSProperties => (on
  ? { fontWeight: 700, outline: '2px solid var(--color-brand-600)' }
  : {})

// Coloured pill that shows "#N". Same visual style as the on-canvas badge.
export function IndexBadge({ label, bgColor }: { label: string; bgColor: string }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        minWidth: 22,
        height: 20,
        padding: '0 5px',
        borderRadius: 999,
        background: bgColor,
        color: contrastTextColor(bgColor),
        fontSize: 11,
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1,
        flexShrink: 0,
        boxShadow: '0 0 0 1.5px rgba(255,255,255,0.7) inset, 0 1px 2px rgba(0,0,0,0.18)',
      }}
    >
      #{label}
    </span>
  )
}

// Stacking-order controls. The four buttons move the item within the shared
// pin+shape z stack, i.e. up and down the list. "To front" / "forward" are
// disabled at the top, "backward" / "to back" at the bottom.
function LayerControls({ t, isTop, isBottom, onMove }: {
  t: T
  isTop: boolean
  isBottom: boolean
  onMove: (move: LayerMove) => void
}) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
      <button type="button" style={smallBtn} disabled={isTop} title={t('adminTour.layer.toFront')} aria-label={t('adminTour.layer.toFront')} onClick={() => onMove('front')}>⤒</button>
      <button type="button" style={smallBtn} disabled={isTop} title={t('adminTour.layer.forward')} aria-label={t('adminTour.layer.forward')} onClick={() => onMove('forward')}>↑</button>
      <button type="button" style={smallBtn} disabled={isBottom} title={t('adminTour.layer.backward')} aria-label={t('adminTour.layer.backward')} onClick={() => onMove('backward')}>↓</button>
      <button type="button" style={smallBtn} disabled={isBottom} title={t('adminTour.layer.toBack')} aria-label={t('adminTour.layer.toBack')} onClick={() => onMove('back')}>⤓</button>
    </span>
  )
}

// Arms a drag on the slide to move this row's annotation(s), or calls it off.
function MoveButton({ t, number, on, onToggle }: { t: T; number: string; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={on}
      aria-label={t('adminTour.annot.move', { number })}
      title={t('adminTour.annot.move', { number })}
      style={{ ...smallBtn, flexShrink: 0, ...pressedStyle(on) }}
    >
      {t('adminTour.annot.moveButton')}
    </button>
  )
}

// What to do on the slide while a Move button is on, beside that button.
function MovingHint({ t, style }: { t: T; style?: React.CSSProperties }) {
  return <div role="status" style={{ fontSize: 12, opacity: 0.8, ...style }}>{t('adminTour.annot.dragToMove')}</div>
}

export default function TourAnnotationList({
  editState,
  setEditState,
  hasNext,
  addingPin,
  setAddingPin,
  pendingPinShape,
  setPendingPinShape,
  addingShape,
  setAddingShape,
  cancelDraft,
  movingKeys,
  setMovingKeys,
  selectedKeys,
  setSelectedKeys,
  openKey,
  setOpenKey,
  onCopyToNext,
  drawIntoGroup,
  setDrawIntoGroup,
  pixelSize,
  lengthEstimated,
  onHoverKey,
  revealNonce = 0,
}: AnnotationListProps) {
  const { t } = useI18n()
  const listRef = React.useRef<HTMLUListElement>(null)
  const onHoverRef = React.useRef(onHoverKey)
  onHoverRef.current = onHoverKey
  const hover = React.useCallback((key: string | null) => onHoverRef.current?.(key), [])
  // A row that leaves (deleted, or the list folded away) under the pointer
  // gets no mouseleave: let go of the glow with the list.
  React.useEffect(() => () => hover(null), [hover])
  // Bring the open row into view: one opened from the canvas, or a new
  // annotation's, may be far down the list.
  React.useEffect(() => {
    if (!openKey || !listRef.current) return
    const el = Array.from(listRef.current.querySelectorAll<HTMLElement>('[data-annotation-key]'))
      .find((li) => li.dataset.annotationKey === openKey)
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [openKey, revealNonce])
  const pins = editState.pins
  const shapes = editState.shapes_l0 || []
  const rows = annotationRows(pins, shapes)
  // Only keys that still name a row count (one may have been removed, grouped
  // or ungrouped under the selection).
  const selected = existingKeys(pins, shapes, selectedKeys)
  const selectedSet = new Set(selected)
  const selectedItems = expandKeys(pins, shapes, selected)

  // Every change goes through here, so the group rules (lib/tourGroups) hold
  // after it: a group left with one member dissolves, members stay together.
  const commit = (next: { pins: PinItem[]; shapes_l0: Shape[] }) => {
    setEditState({ ...editState, ...normalizeGroups(next.pins, next.shapes_l0) })
  }
  // These three also run as a colour's box loses the focus to the slide, in the
  // very event that ends a drag there: they change the state as that drag left
  // it, which this render has not seen yet.
  const updatePin = (pinId: string, patch: Partial<PinItem>) => {
    setEditState((prev) => prev && { ...prev, pins: prev.pins.map((p) => (p.id === pinId ? { ...p, ...patch } : p)) })
  }
  const updateShape = (shapeId: string, patch: Partial<Shape>) => {
    setEditState((prev) => prev && { ...prev, shapes_l0: prev.shapes_l0.map((s) => (s.id === shapeId ? { ...s, ...patch } : s)) })
  }
  const recolor = (groupId: string, color: string) => {
    setEditState((prev) => prev && { ...prev, ...recolorGroup(prev.pins, prev.shapes_l0, groupId, color) })
  }
  const moveRow = (rowKey: string, move: LayerMove) => {
    commit(moveBlock(pins, shapes, (b) => blockKey(b) === rowKey, move))
  }
  // Remove annotations from the step (saved with the step, like every other
  // edit here) and from the selection and the open row. `keys` may name
  // groups, which stand for all their members.
  const removeKeys = (keys: readonly string[]) => {
    const gone = new Set(expandKeys(pins, shapes, keys))
    keys.forEach((k) => gone.add(k))
    commit(removeAnnotations(pins, shapes, gone))
    setSelectedKeys(selected.filter((k) => !gone.has(k)))
    if (openKey && gone.has(openKey)) setOpenKey(null)
  }
  const deleteSelected = () => {
    if (selected.length === 0) return
    // Several at once is easy to do by accident; one is undone by Cancel as
    // cheaply as it was done.
    if (selectedItems.length > 1 && !confirm(t('adminTour.annot.deleteManyConfirm', { count: selectedItems.length }))) return
    removeKeys(selected)
  }
  const groupSelected = () => {
    const pinIds = new Set<string>()
    const shapeIds = new Set<string>()
    for (const key of selectedItems) {
      const [kind, ...rest] = key.split(':')
      ;(kind === 'pin' ? pinIds : shapeIds).add(rest.join(':'))
    }
    const out = groupTogether(pins, shapes, pinIds, shapeIds)
    if (!out.groupId) return
    setEditState({ ...editState, pins: out.pins, shapes_l0: out.shapes_l0 })
    setSelectedKeys([])
    setOpenKey(groupKey(out.groupId))
  }
  const toggleSelected = (key: string) => {
    setSelectedKeys(selectedSet.has(key) ? selected.filter((k) => k !== key) : [...selected, key])
  }

  const armPin = (sh: PinShape) => {
    if (addingPin && pendingPinShape === sh) {
      setAddingPin(false)
      setPendingPinShape(null)
      return
    }
    setPendingPinShape(sh)
    setAddingPin(true)
  }
  const toggleAddingShape = (kind: ShapeKind) => {
    const next = addingShape === kind ? null : kind
    setAddingShape(next)
    cancelDraft()
    // Entering shape mode cancels any armed pin placement (setAddingShape
    // already clears addingPin in the hook); also drop the pending pin-shape
    // choice so the pin tool doesn't reopen pre-armed on the next click.
    if (next !== null) setPendingPinShape(null)
  }
  const isMoving = (keys: readonly string[]) =>
    movingKeys !== null && movingKeys.length === keys.length && keys.every((k) => movingKeys.includes(k))
  const toggleMoving = (keys: readonly string[]) => {
    const next = isMoving(keys) ? null : keys
    setMovingKeys(next)
    // As for a shape tool: the armed pin is cleared by the hook, its choice here.
    if (next !== null) setPendingPinShape(null)
  }
  // The mode is over once no button here shows it on: other rows ticked, the
  // rows grouped, the member's group closed, the list folded away. The next
  // drag would otherwise move annotations that nothing says it is about to.
  const openGroup = openGroupId(rows, openKey)
  const movingShown = movingKeys !== null && (isMoving(selected) || rows.some((r) => (
    isMoving([r.key]) || (r.kind === 'group' && r.groupId === openGroup && r.members.some((m) => isMoving([m.key])))
  )))
  const setMovingKeysRef = React.useRef(setMovingKeys)
  React.useEffect(() => { setMovingKeysRef.current = setMovingKeys }, [setMovingKeys])
  React.useEffect(() => {
    if (movingKeys !== null && !movingShown) setMovingKeysRef.current(null)
  }, [movingKeys, movingShown])
  React.useEffect(() => () => setMovingKeysRef.current(null), [])

  const armedHint = addingPin
    ? `${t(`adminTour.pinShape.${pendingPinShape ?? 'pin'}`)}：${t('adminTour.clickCanvasToPlace')}`
    : addingShape === 'freehand'
    ? t('adminTour.dragCanvasToTrace')
    : addingShape === 'circle'
    ? t('adminTour.dragCanvasToDrawCircle')
    : addingShape === 'line'
    ? t('adminTour.dragCanvasToDrawLine')
    : addingShape === 'bracket'
    ? t('adminTour.dragCanvasToDrawBracket')
    : addingShape
    ? t('adminTour.dragCanvasToDraw')
    : null
  const drawIntoRow = drawIntoGroup ? rows.find((r) => r.kind === 'group' && r.groupId === drawIntoGroup) : undefined

  const toolLabelStyle: React.CSSProperties = { fontSize: 11, fontWeight: 700, opacity: 0.7, minWidth: 48 }

  return (
    <div>
      {/* Tools */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <span style={toolLabelStyle}>{t('adminTour.section.markers')}</span>
          {PIN_SHAPES.map((sh) => {
            const on = addingPin && (pendingPinShape ?? 'pin') === sh
            return (
              <button key={sh} type="button" aria-pressed={on} onClick={() => armPin(sh)} style={pressedStyle(on)}>
                {PIN_SHAPE_ICON[sh]} {on ? t('adminTour.cancel') : t(`adminTour.pinShape.${sh}`)}
              </button>
            )
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          <span style={toolLabelStyle}>{t('adminTour.section.shapes')}</span>
          {SHAPE_KINDS.map((kind) => {
            const on = addingShape === kind
            return (
              <button key={kind} type="button" aria-pressed={on} onClick={() => toggleAddingShape(kind)} style={pressedStyle(on)}>
                {SHAPE_KIND_ICON[kind]} {on ? t('adminTour.cancel') : t(`adminTour.shapeKind.${kind}`)}
              </button>
            )
          })}
        </div>
        {armedHint && <div role="status" style={{ fontSize: 12, opacity: 0.8 }}>{armedHint}</div>}
        {drawIntoRow && drawIntoRow.kind === 'group' && (
          <div role="status" style={{
            display: 'flex', alignItems: 'center', gap: 6, fontSize: 12,
            padding: '4px 8px', borderRadius: 8, background: 'var(--color-surface-muted)',
          }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              {t('adminTour.group.drawingInto', { name: groupName(t, drawIntoRow) })}
            </span>
            <button type="button" style={smallBtn} onClick={() => setDrawIntoGroup(null)}>{t('adminTour.group.drawDone')}</button>
          </div>
        )}
      </div>

      {/* Bulk actions for the ticked rows */}
      {selected.length > 0 && (
        <div
          role="toolbar"
          aria-label={t('adminTour.annot.selectedCount', { count: selected.length })}
          style={{
            display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap',
            marginTop: 8, padding: '6px 8px', borderRadius: 8,
            background: 'var(--color-brand-50, #ecfdf5)', border: '1px solid var(--color-brand-200, #a7f3d0)',
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 700 }}>{t('adminTour.annot.selectedCount', { count: selected.length })}</span>
          <button type="button" onClick={groupSelected} disabled={selectedItems.length < 2} title={t('adminTour.group.makeTitle')}>
            {t('adminTour.group.make')}
          </button>
          <button type="button" aria-pressed={isMoving(selected)} onClick={() => toggleMoving(selected)} style={pressedStyle(isMoving(selected))}>
            {t('adminTour.annot.moveButton')}
          </button>
          <button type="button" onClick={() => onCopyToNext(selected)} disabled={!hasNext} title={hasNext ? undefined : t('adminTour.annot.noNextStep')}>
            {t('adminTour.copyToNextStep')}
          </button>
          <button type="button" onClick={deleteSelected}>{t('adminTour.annot.deleteSelected')}</button>
          <button type="button" onClick={() => setSelectedKeys([])}>{t('adminTour.annot.clearSelection')}</button>
          {/* One row's own button says it on that row. */}
          {selected.length > 1 && isMoving(selected) && <MovingHint t={t} />}
        </div>
      )}

      {rows.length === 0 ? (
        <div style={{ fontSize: 12, opacity: 0.6, marginTop: 8 }}>{t('adminTour.annot.empty')}</div>
      ) : (
        <ul
          ref={listRef}
          aria-label={t('adminTour.section.annotations')}
          style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, border: '1px solid var(--color-border)', borderRadius: 8, overflow: 'hidden' }}
        >
          {rows.map((row, i) => {
            const common = {
              t,
              first: i === 0,
              selected: selectedSet.has(row.key),
              hasNext,
              isTop: i === 0,
              isBottom: i === rows.length - 1,
              onToggleSelected: () => toggleSelected(row.key),
              onMove: (m: LayerMove) => moveRow(row.key, m),
              moving: isMoving([row.key]),
              onToggleMoving: () => toggleMoving([row.key]),
              onHover: hover,
            }
            if (row.kind === 'group') {
              const open = openKey === row.key || row.members.some((m) => m.key === openKey)
              return (
                <GroupRowItem
                  key={row.key}
                  {...common}
                  row={row}
                  open={open}
                  openKey={openKey}
                  setOpenKey={setOpenKey}
                  drawingInto={drawIntoGroup === row.groupId}
                  onToggleOpen={() => setOpenKey(open ? null : row.key)}
                  onDelete={() => {
                    if (!confirm(t('adminTour.group.deleteConfirm', { name: groupName(t, row), count: row.members.length }))) return
                    removeKeys([row.key])
                  }}
                  onCopyToNext={() => onCopyToNext([row.key])}
                  onUngroup={() => {
                    setEditState({ ...editState, ...ungroup(pins, shapes, row.groupId) })
                    if (drawIntoGroup === row.groupId) setDrawIntoGroup(null)
                    setOpenKey(null)
                  }}
                  onRecolor={(c) => recolor(row.groupId, c)}
                  onDrawInto={() => setDrawIntoGroup(drawIntoGroup === row.groupId ? null : row.groupId)}
                  isMoving={isMoving}
                  toggleMoving={toggleMoving}
                  onLeave={(member) => {
                    commit(leaveGroup(pins, shapes, member.kind, member.item.id))
                    if (openKey === member.key) setOpenKey(null)
                  }}
                  onDeleteMember={(member) => removeKeys([member.key])}
                  onCopyMemberToNext={(member) => onCopyToNext([member.key])}
                  updatePin={updatePin}
                  updateShape={updateShape}
                  pixelSize={pixelSize}
                  lengthEstimated={lengthEstimated}
                />
              )
            }
            return (
              <AnnotationRowItem
                key={row.key}
                {...common}
                row={row}
                open={openKey === row.key}
                onToggleOpen={() => setOpenKey(openKey === row.key ? null : row.key)}
                onDelete={() => removeKeys([row.key])}
                onCopyToNext={() => onCopyToNext([row.key])}
                updatePin={updatePin}
                updateShape={updateShape}
                pixelSize={pixelSize}
                lengthEstimated={lengthEstimated}
              />
            )
          })}
        </ul>
      )}
      {rows.length > 0 && (
        <div style={{ fontSize: 11, opacity: 0.6, marginTop: 6 }}>{t('adminTour.annot.canvasHint')}</div>
      )}
    </div>
  )
}

// The row key of a block of the stack (see lib/tourGroups.annotationBlocks).
function blockKey(block: Block): string {
  if (block.groupId) return groupKey(block.groupId)
  const e = block.entries[0]
  return annotationKey(e.kind, e.item.id)
}

function itemColor(row: ItemRow): string {
  return row.kind === 'pin' ? resolvePinColor(row.item.color) : resolveShapeColor(row.item.stroke_color)
}

function rowColor(row: AnnotationRow): string {
  return row.kind === 'group' ? itemColor(row.members[0]) : itemColor(row)
}

// The i18n key of an annotation's kind name.
function kindKey(entry: { kind: 'pin'; item: PinItem } | { kind: 'shape'; item: Shape }): string {
  return entry.kind === 'pin' ? `adminTour.pinShape.${entry.item.shape}` : `adminTour.shapeKind.${normalizeShapeKind(entry.item.kind)}`
}

function rowKindLabel(t: T, row: ItemRow): string {
  if (row.kind === 'pin') return `${PIN_SHAPE_ICON[row.item.shape]} ${t(kindKey(row))}`
  return `${SHAPE_KIND_ICON[normalizeShapeKind(row.item.kind)]} ${t(kindKey(row))}`
}

// A group's name: its first label and what it is made of, e.g.
// "Vessel invasion (Freehand ×3)".
export function groupName(t: T, row: GroupRow): string {
  const { label, counts } = groupSummary(row.entries, kindKey)
  const kinds = counts.map(([k, n]) => `${t(k)} ×${n}`).join(t('adminTour.group.kindSeparator'))
  return t('adminTour.group.name', { label: label || t('adminTour.group.unnamed'), kinds })
}

type RowCommon = {
  t: T
  first: boolean
  selected: boolean
  hasNext: boolean
  isTop: boolean
  isBottom: boolean
  onToggleSelected: () => void
  onMove: (m: LayerMove) => void
  moving: boolean
  onToggleMoving: () => void
  onHover: (key: string | null) => void
}

// Scrolled to with room for the sticky save bar below the list.
const rowScrollMargins: React.CSSProperties = { scrollMarginTop: 8, scrollMarginBottom: 72 }

type DetailProps = {
  updatePin: (id: string, patch: Partial<PinItem>) => void
  updateShape: (id: string, patch: Partial<Shape>) => void
  pixelSize: PixelSize
  lengthEstimated: boolean
}

function rowStyle(first: boolean, selected: boolean, open: boolean): React.CSSProperties {
  return {
    borderTop: first ? 'none' : '1px solid var(--color-border)',
    background: selected ? 'var(--color-brand-50, #ecfdf5)' : open ? 'var(--color-surface-muted)' : undefined,
  }
}

const rowLineStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', minHeight: 34, boxSizing: 'border-box' }

const toggleStyle: React.CSSProperties = {
  flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6,
  background: 'transparent', border: 'none', padding: '4px 2px', cursor: 'pointer',
  font: 'inherit', fontSize: 12, color: 'inherit', textAlign: 'left',
}

function ItemSummary({ t, row, open }: { t: T; row: ItemRow; open: boolean }) {
  const labelText = (row.item.label || '').trim()
  return (
    <>
      <span style={{ opacity: 0.7, flexShrink: 0 }}>{rowKindLabel(t, row)}</span>
      {row.kind === 'pin' && row.item.shape === 'arrow' && (
        <span style={{ fontSize: 11, opacity: 0.65, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
          {Math.round(normalizeRotationDeg(row.item.rotation_deg))}°
        </span>
      )}
      <span style={{
        flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        fontStyle: labelText ? 'normal' : 'italic', opacity: labelText ? 1 : 0.5,
      }}>
        {labelText || t('adminTour.untitledItem')}
      </span>
      <span aria-hidden style={{ flexShrink: 0, opacity: 0.6 }}>{open ? '▾' : '▸'}</span>
    </>
  )
}

function ItemDetails({ t, row, updatePin, updateShape, pixelSize, lengthEstimated }: { t: T; row: ItemRow } & DetailProps) {
  return row.kind === 'pin'
    ? <PinDetails t={t} pin={row.item} update={(patch) => updatePin(row.item.id, patch)} />
    : <ShapeDetails t={t} shape={row.item} update={(patch) => updateShape(row.item.id, patch)} pixelSize={pixelSize} lengthEstimated={lengthEstimated} />
}

function AnnotationRowItem({
  t, row, first, selected, open, hasNext, isTop, isBottom,
  onToggleSelected, onToggleOpen, onDelete, onMove, moving, onToggleMoving, onCopyToNext, onHover, ...details
}: RowCommon & DetailProps & {
  row: ItemRow
  open: boolean
  onToggleOpen: () => void
  onDelete: () => void
  onCopyToNext: () => void
}) {
  const detailsId = React.useId()
  return (
    <li
      data-annotation-key={row.key}
      style={{ ...rowStyle(first, selected, open), ...rowScrollMargins }}
      onMouseEnter={() => onHover(row.key)}
      onMouseLeave={() => onHover(null)}
    >
      <div style={rowLineStyle}>
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelected}
          aria-label={t('adminTour.annot.select', { number: row.number })}
        />
        <IndexBadge label={row.number} bgColor={itemColor(row)} />
        <button type="button" onClick={onToggleOpen} aria-expanded={open} aria-controls={detailsId} style={toggleStyle}>
          <ItemSummary t={t} row={row} open={open} />
        </button>
        <MoveButton t={t} number={row.number} on={moving} onToggle={onToggleMoving} />
        <button
          type="button"
          onClick={onDelete}
          aria-label={t('adminTour.annot.delete', { number: row.number })}
          title={t('adminTour.annot.delete', { number: row.number })}
          style={smallBtn}
        >
          ✕
        </button>
      </div>
      {moving && <MovingHint t={t} style={{ padding: '0 8px 6px 36px' }} />}

      {open && (
        <div id={detailsId} style={{ padding: '2px 8px 10px 36px', display: 'grid', gap: 8 }}>
          <ItemDetails t={t} row={row} {...details} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, opacity: 0.8 }}>{t('adminTour.annot.layer')}</span>
            <LayerControls t={t} isTop={isTop} isBottom={isBottom} onMove={onMove} />
            <button
              type="button"
              onClick={onCopyToNext}
              disabled={!hasNext}
              title={hasNext ? undefined : t('adminTour.annot.noNextStep')}
              style={{ ...smallBtn, marginLeft: 'auto' }}
            >
              {t('adminTour.copyToNextStep')}
            </button>
          </div>
        </div>
      )}
    </li>
  )
}

function GroupRowItem({
  t, row, first, selected, open, hasNext, isTop, isBottom, openKey, setOpenKey, drawingInto,
  onToggleSelected, onToggleOpen, onDelete, onMove, moving, onToggleMoving, onCopyToNext, onUngroup, onRecolor, onDrawInto,
  isMoving, toggleMoving, onLeave, onDeleteMember, onCopyMemberToNext, onHover, ...details
}: RowCommon & DetailProps & {
  row: GroupRow
  open: boolean
  openKey: string | null
  setOpenKey: (key: string | null) => void
  drawingInto: boolean
  onToggleOpen: () => void
  onDelete: () => void
  onCopyToNext: () => void
  onUngroup: () => void
  onRecolor: (color: string) => void
  onDrawInto: () => void
  // The members' own Move buttons (row keys, as for the list's rows).
  isMoving: (keys: readonly string[]) => boolean
  toggleMoving: (keys: readonly string[]) => void
  onLeave: (member: ItemRow) => void
  onDeleteMember: (member: ItemRow) => void
  onCopyMemberToNext: (member: ItemRow) => void
}) {
  const detailsId = React.useId()
  const name = groupName(t, row)
  const firstMember = row.members[0]
  // Members in more than one colour show none (no swatch pressed, an empty
  // hex box), so any colour picked or typed is given to all of them.
  const firstShown = itemColor(firstMember).toLowerCase()
  const mixed = !row.members.every((m) => itemColor(m).toLowerCase() === firstShown)
  const color = mixed ? '' : (firstMember.kind === 'pin' ? firstMember.item.color : firstMember.item.stroke_color)
  return (
    <li
      data-annotation-key={row.key}
      style={{ ...rowStyle(first, selected, open), ...rowScrollMargins }}
      onMouseEnter={() => onHover(row.key)}
      onMouseLeave={() => onHover(null)}
    >
      <div style={rowLineStyle}>
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelected}
          aria-label={t('adminTour.annot.select', { number: row.number })}
        />
        <IndexBadge label={row.number} bgColor={rowColor(row)} />
        <button type="button" onClick={onToggleOpen} aria-expanded={open} aria-controls={detailsId} style={toggleStyle}>
          <span aria-hidden style={{ opacity: 0.7, flexShrink: 0 }}>▣</span>
          <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
            {name}
          </span>
          <span aria-hidden style={{ flexShrink: 0, opacity: 0.6 }}>{open ? '▾' : '▸'}</span>
        </button>
        <MoveButton t={t} number={row.number} on={moving} onToggle={onToggleMoving} />
        <button
          type="button"
          onClick={onDelete}
          aria-label={t('adminTour.annot.delete', { number: row.number })}
          title={t('adminTour.annot.delete', { number: row.number })}
          style={smallBtn}
        >
          ✕
        </button>
      </div>
      {moving && <MovingHint t={t} style={{ padding: '0 8px 6px 36px' }} />}

      {open && (
        <div id={detailsId} style={{ padding: '2px 8px 10px 36px', display: 'grid', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <button type="button" style={smallBtn} aria-pressed={drawingInto} onClick={onDrawInto} title={t('adminTour.group.drawIntoTitle')}>
              ✎ {t('adminTour.group.drawInto')}
            </button>
            <button type="button" style={smallBtn} onClick={onUngroup}>{t('adminTour.group.ungroup')}</button>
            <button
              type="button"
              onClick={onCopyToNext}
              disabled={!hasNext}
              title={hasNext ? undefined : t('adminTour.annot.noNextStep')}
              style={{ ...smallBtn, marginLeft: 'auto' }}
            >
              {t('adminTour.copyToNextStep')}
            </button>
          </div>
          <ColorControls
            t={t}
            color={color}
            mixed={mixed}
            names="adminTour.shapeColor"
            pickerLabel={t('adminTour.group.colorPicker')}
            onChange={onRecolor}
          >
            <span style={{ fontSize: 12, opacity: 0.85 }}>{t('adminTour.group.color')}</span>
          </ColorControls>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 12, opacity: 0.8 }}>{t('adminTour.annot.layer')}</span>
            <LayerControls t={t} isTop={isTop} isBottom={isBottom} onMove={onMove} />
          </div>
          <ul
            aria-label={t('adminTour.group.members', { name })}
            style={{ listStyle: 'none', margin: 0, padding: 0, border: '1px solid var(--color-border)', borderRadius: 6, background: 'var(--color-surface)' }}
          >
            {row.members.map((member, k) => (
              <MemberRowItem
                key={member.key}
                t={t}
                row={member}
                first={k === 0}
                open={openKey === member.key}
                hasNext={hasNext}
                onToggleOpen={() => setOpenKey(openKey === member.key ? row.key : member.key)}
                moving={isMoving([member.key])}
                onToggleMoving={() => toggleMoving([member.key])}
                onLeave={() => onLeave(member)}
                onDelete={() => onDeleteMember(member)}
                onCopyToNext={() => onCopyMemberToNext(member)}
                // Back on the group's own part of the row: the whole group.
                onHover={(key) => onHover(key ?? row.key)}
                {...details}
              />
            ))}
          </ul>
        </div>
      )}
    </li>
  )
}

function MemberRowItem({
  t, row, first, open, hasNext, moving, onToggleOpen, onToggleMoving, onLeave, onDelete, onCopyToNext, onHover, ...details
}: DetailProps & {
  t: T
  row: ItemRow
  first: boolean
  open: boolean
  hasNext: boolean
  moving: boolean
  onToggleOpen: () => void
  onToggleMoving: () => void
  onLeave: () => void
  onDelete: () => void
  onCopyToNext: () => void
  onHover: (key: string | null) => void
}) {
  const detailsId = React.useId()
  return (
    <li
      data-annotation-key={row.key}
      style={{ borderTop: first ? 'none' : '1px solid var(--color-border)', ...rowScrollMargins }}
      onMouseEnter={() => onHover(row.key)}
      onMouseLeave={() => onHover(null)}
    >
      <div style={{ ...rowLineStyle, minHeight: 30 }}>
        <IndexBadge label={row.number} bgColor={itemColor(row)} />
        <button type="button" onClick={onToggleOpen} aria-expanded={open} aria-controls={detailsId} style={toggleStyle}>
          <ItemSummary t={t} row={row} open={open} />
        </button>
        <MoveButton t={t} number={row.number} on={moving} onToggle={onToggleMoving} />
        <button
          type="button"
          onClick={onLeave}
          aria-label={t('adminTour.group.leave', { number: row.number })}
          title={t('adminTour.group.leave', { number: row.number })}
          style={smallBtn}
        >
          ⤴
        </button>
        <button
          type="button"
          onClick={onDelete}
          aria-label={t('adminTour.annot.delete', { number: row.number })}
          title={t('adminTour.annot.delete', { number: row.number })}
          style={smallBtn}
        >
          ✕
        </button>
      </div>
      {moving && <MovingHint t={t} style={{ padding: '0 8px 6px 30px' }} />}
      {open && (
        <div id={detailsId} style={{ padding: '2px 8px 10px 30px', display: 'grid', gap: 8 }}>
          <ItemDetails t={t} row={row} {...details} />
          <div>
            <button
              type="button"
              onClick={onCopyToNext}
              disabled={!hasNext}
              title={hasNext ? t('adminTour.group.copyMemberTitle') : t('adminTour.annot.noNextStep')}
              style={smallBtn}
            >
              {t('adminTour.copyToNextStep')}
            </button>
          </div>
        </div>
      )}
    </li>
  )
}

function PinDetails({ t, pin, update }: { t: T; pin: PinItem; update: (patch: Partial<PinItem>) => void }) {
  return (
    <>
      {pin.shape === 'arrow' && (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <button type="button" onClick={() => update({ rotation_deg: normalizeRotationDeg(pin.rotation_deg - 45) })} title={t('adminTour.rotateLeft')}>−45°</button>
          <span style={{ minWidth: 34, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>{Math.round(normalizeRotationDeg(pin.rotation_deg))}°</span>
          <button type="button" onClick={() => update({ rotation_deg: normalizeRotationDeg(pin.rotation_deg + 45) })} title={t('adminTour.rotateRight')}>+45°</button>
        </div>
      )}
      <ColorControls
        t={t}
        color={pin.color}
        names="adminTour.pinColor"
        pickerLabel={t('adminTour.pinColorPicker')}
        onChange={(c) => update({ color: c })}
      />
      <label style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ flexShrink: 0 }}>{t('adminTour.pinLabel')}</span>
        <input
          type="text"
          value={pin.label}
          maxLength={255}
          placeholder={t('adminTour.pinLabelPlaceholder')}
          onChange={(e) => update({ label: e.target.value })}
          style={{ flex: 1, minWidth: 0 }}
        />
      </label>
    </>
  )
}

function ShapeDetails({ t, shape, update, pixelSize, lengthEstimated }: {
  t: T
  shape: Shape
  update: (patch: Partial<Shape>) => void
  pixelSize: PixelSize
  lengthEstimated: boolean
}) {
  const kind = normalizeShapeKind(shape.kind)
  // A bracket's new vertices, with the bounding box that goes with them.
  const setPoints = (points: Shape['points']) => update({ points, ...freehandBounds(points) })
  const straight = kind === 'line' || kind === 'bracket'
  const armPct = Math.round(bracketArmRatio(shape.points) * 100)
  return (
    <>
      <ShapeStyleControls
        t={t}
        style={{ stroke_color: shape.stroke_color, fill_enabled: shape.fill_enabled, fill_opacity: shape.fill_opacity }}
        onChange={(patch) => update(patch)}
        fillable={!straight}
      />
      {straight && (
        <div style={{ fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
          {t('adminTour.shapeLength', { length: formatLengthUm(spineLengthUm(shape.points, pixelSize)) })}
          {lengthEstimated && <span style={{ marginLeft: 6, color: 'var(--color-text-muted)' }}>({t('adminTour.fovEstimatedShort')})</span>}
        </div>
      )}
      {kind === 'bracket' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>{t('adminTour.bracket.arm')}</span>
            <input
              type="range"
              min={Math.round(BRACKET_ARM_MIN * 100)}
              max={Math.round(BRACKET_ARM_MAX * 100)}
              step={1}
              value={armPct}
              onChange={(e) => setPoints(withArmRatio(shape.points, Number(e.target.value) / 100))}
              style={{ width: 110 }}
            />
            <span style={{ minWidth: 34, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{armPct}%</span>
          </label>
          <button type="button" style={smallBtn} onClick={() => setPoints(flipBracket(shape.points))}>
            ⇋ {t('adminTour.bracket.flip')}
          </button>
        </div>
      )}
      {kind === 'freehand' && (
        <label style={{ fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          <input
            type="checkbox"
            checked={shape.smoothing !== false}
            onChange={(e) => update({ smoothing: e.target.checked })}
          />
          <span>{t('adminTour.shapeSmoothing')}</span>
        </label>
      )}
      <div style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <label style={{ flex: 1, minWidth: 200, display: 'flex', alignItems: 'center', gap: 6 }}>
          <span style={{ flexShrink: 0 }}>{t('adminTour.shapeLabel')}</span>
          <input
            type="text"
            value={shape.label || ''}
            maxLength={255}
            placeholder={t('adminTour.shapeLabelPlaceholder')}
            onChange={(e) => update({ label: e.target.value })}
            style={{ flex: 1, minWidth: 0 }}
          />
        </label>
        <select
          value={normalizeShapeLabelPosition(shape.label_position)}
          onChange={(e) => update({ label_position: e.target.value as ShapeLabelPosition })}
          aria-label={t('adminTour.annot.labelPosition')}
          style={{ fontSize: 12 }}
        >
          {SHAPE_LABEL_POSITIONS.map((pos) => (
            <option key={pos} value={pos}>{t(`adminTour.shapeLabelPosition.${pos}`)}</option>
          ))}
        </select>
      </div>
      <div style={{ fontSize: 11, opacity: 0.6, fontVariantNumeric: 'tabular-nums' }}>
        ({Math.round(shape.x)}, {Math.round(shape.y)}) · {Math.round(shape.w)}×{Math.round(shape.h)} px
      </div>
    </>
  )
}

// Preset swatches, a native picker and a hex text field for one annotation
// color (a pin's, or a shape's stroke). A preset is stored by name, a custom
// color as "#rrggbb"; the text field commits only a valid hex, on Enter or blur.
// `names` is the i18n key prefix of the preset names (`${names}.${preset}`).
// `mixed` (a group whose members differ) shows no colour: the picker gets a
// many-coloured face instead of one colour it doesn't have.
export function ColorControls({
  t,
  color,
  mixed = false,
  names,
  pickerLabel,
  onChange,
  children,
}: {
  t: T
  color: string
  mixed?: boolean
  names: string
  pickerLabel: string
  onChange: (next: string) => void
  children?: React.ReactNode
}) {
  const mixedHintId = React.useId()
  // The code of the colour drawn, as the badge shows it: a preset's hex, a
  // stored hex, and the default red for a value the canvas can't draw (one
  // with spaces round it included), so typing the code meant applies it.
  const shownHex = mixed ? '' : resolvePinColor(color)
  // The box shows that code, again whenever it changes. Synced as it renders
  // (not in an effect after), so no render pairs the new colour with the old
  // text: that would read as a code typed and not applied.
  const [hexDraft, setHexDraft] = React.useState<string>(shownHex)
  const [syncedHex, setSyncedHex] = React.useState<string>(shownHex)
  if (syncedHex !== shownHex) {
    setSyncedHex(shownHex)
    setHexDraft(shownHex)
  }
  // Only a colour that differs from the one shown: passing through the box,
  // or typing and then undoing, must not turn a named colour into its hex.
  // (A group in mixed colours shows none, so any colour typed there is
  // applied.)
  const applyHexDraft = () => {
    const next = hexDraft.trim()
    if (isHexColor(next) && next.toLowerCase() !== shownHex.toLowerCase()) onChange(next)
  }
  // A code that Enter or blur would apply is an unsaved edit until then.
  const pending = isHexColor(hexDraft) && hexDraft.trim().toLowerCase() !== shownHex.toLowerCase()
  const reportDraft = React.useContext(ColorDraftContext)
  const boxId = React.useId()
  React.useEffect(() => {
    if (!reportDraft || !pending) return
    reportDraft(boxId, true)
    return () => reportDraft(boxId, false)
  }, [reportDraft, boxId, pending])
  // The native picker always holds some colour. Mixed, it holds one nobody
  // picks on purpose, so whatever is picked differs from it and is applied.
  const showMixed = mixed && !isHexColor(hexDraft)
  const pickerValue = isHexColor(hexDraft) ? hexDraft.trim() : showMixed ? MIXED_PICKER_VALUE : shownHex
  const mixedHint = mixed ? t('adminTour.group.colorMixed') : ''

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      {children}
      {PIN_COLOR_ORDER.map((name) => {
        const selected = color === name
        return (
          <button
            key={name}
            type="button"
            onClick={() => onChange(name)}
            title={t(`${names}.${name}`)}
            aria-label={t(`${names}.${name}`)}
            aria-pressed={selected}
            style={{
              width: 20,
              height: 20,
              borderRadius: '50%',
              background: PIN_COLORS[name],
              border: selected ? '2px solid var(--color-text, #111)' : '1px solid rgba(0,0,0,0.25)',
              boxShadow: selected ? '0 0 0 2px rgba(255,255,255,0.9) inset' : 'none',
              cursor: 'pointer',
              padding: 0,
            }}
          />
        )
      })}
      <span style={{ position: 'relative', display: 'inline-flex' }}>
        <input
          type="color"
          value={pickerValue}
          onChange={(e) => {
            const v = e.target.value
            setHexDraft(v)
            onChange(v)
          }}
          aria-label={pickerLabel}
          aria-describedby={mixed ? mixedHintId : undefined}
          title={showMixed ? `${pickerLabel} (${mixedHint})` : pickerLabel}
          style={{ width: 28, height: 24, border: '1px solid var(--color-border)', borderRadius: 4, padding: 0, background: 'transparent' }}
        />
        {showMixed && (
          <span aria-hidden data-mixed-colors="" style={{ position: 'absolute', inset: 1, borderRadius: 3, pointerEvents: 'none', background: MIXED_SWATCH }} />
        )}
      </span>
      {mixed && <span id={mixedHintId} hidden>{mixedHint}</span>}
      <input
        type="text"
        value={hexDraft}
        maxLength={32}
        placeholder="#rrggbb"
        aria-label={pickerLabel}
        aria-describedby={mixed ? mixedHintId : undefined}
        onChange={(e) => setHexDraft(e.target.value)}
        // Not the Enter that commits an IME composition (keyCode 229 is how
        // browsers that leave isComposing unset mark it).
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) applyHexDraft() }}
        onBlur={applyHexDraft}
        // Ctrl+S lets it apply what was typed before saving (AdminTourEditor).
        data-commit-on-blur=""
        style={{ width: 96, fontSize: 12, fontFamily: 'monospace' }}
      />
    </div>
  )
}

// Color / fill / opacity controls used in a shape's details. `fillable` is
// false for the kinds that are only a stroke (line, bracket).
function ShapeStyleControls({
  t,
  style,
  onChange,
  fillable = true,
}: {
  t: T
  style: { stroke_color: string; fill_enabled: boolean; fill_opacity: number }
  onChange: (patch: { stroke_color?: string; fill_enabled?: boolean; fill_opacity?: number }) => void
  fillable?: boolean
}) {
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      <ColorControls
        t={t}
        color={style.stroke_color}
        names="adminTour.shapeColor"
        pickerLabel={t('adminTour.shapeColorPicker')}
        onChange={(c) => onChange({ stroke_color: c })}
      >
        <span style={{ fontSize: 12, opacity: 0.85 }}>{t('adminTour.shapeStrokeColor')}</span>
      </ColorControls>

      {fillable && <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
          <input
            type="checkbox"
            checked={style.fill_enabled}
            onChange={(e) => onChange({ fill_enabled: e.target.checked })}
          />
          {t('adminTour.shapeFillEnabled')}
        </label>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, opacity: style.fill_enabled ? 1 : 0.5 }}>
          <span>{t('adminTour.shapeFillOpacity')}</span>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={Math.round(style.fill_opacity * 100)}
            disabled={!style.fill_enabled}
            onChange={(e) => onChange({ fill_opacity: Number(e.target.value) / 100 })}
            style={{ width: 120 }}
          />
          <span style={{ minWidth: 34, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
            {Math.round(style.fill_opacity * 100)}%
          </span>
        </label>
      </div>}
    </div>
  )
}
