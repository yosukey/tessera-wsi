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
  normalizeShapeKind,
  normalizeShapeLabelPosition,
  resolveShapeColor,
} from '../../lib/tourShapes'
import { orderAnnotations, reorderAnnotation, type AnnotationKind, type LayerMove } from '../../lib/tourLayers'
import { annotationRows, existingKeys, removeAnnotations, type AnnotationRow } from '../../lib/tourAnnotationList'
import type { EditState } from '../../lib/tourEditHelpers'

type T = (key: any, vars?: any) => string

export interface AnnotationListProps {
  editState: EditState
  setEditState: (next: EditState) => void
  hasNext: boolean
  addingPin: boolean
  setAddingPin: (v: boolean) => void
  pendingPinShape: PinShape | null
  setPendingPinShape: (v: PinShape | null) => void
  addingShape: ShapeKind | null
  setAddingShape: (v: ShapeKind | null) => void
  cancelDraft: () => void
  // Rows ticked for a bulk action (annotationKey form). Kept by the editor so
  // the canvas can outline them too.
  selectedKeys: readonly string[]
  setSelectedKeys: (keys: string[]) => void
  // The one row whose details are open, or null. Kept by the editor so a
  // newly placed annotation can open itself.
  openKey: string | null
  setOpenKey: (key: string | null) => void
  // Append copies of these annotations to the next step.
  onCopyToNext: (keys: string[]) => void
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
const SHAPE_KIND_ICON: Record<ShapeKind, string> = { rect: '▭', circle: '○', freehand: '〜' }

const smallBtn: React.CSSProperties = { fontSize: 11, lineHeight: 1, padding: '3px 6px' }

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
  selectedKeys,
  setSelectedKeys,
  openKey,
  setOpenKey,
  onCopyToNext,
}: AnnotationListProps) {
  const { t } = useI18n()
  const pins = editState.pins
  const shapes = editState.shapes_l0 || []
  const rows = annotationRows(pins, shapes)
  // Only keys that still name an annotation count (one may have been removed
  // under the selection).
  const selected = existingKeys(pins, shapes, selectedKeys)
  const selectedSet = new Set(selected)

  // Combined stacking order, bottom → top, for the layer buttons' ends.
  const layerOrder = orderAnnotations(pins, shapes)
  const layerPos = new Map<string, number>()
  layerOrder.forEach((entry, i) => layerPos.set(`${entry.kind}:${entry.item.id}`, i))

  const updatePin = (pinId: string, patch: Partial<PinItem>) => {
    setEditState({ ...editState, pins: pins.map((p) => (p.id === pinId ? { ...p, ...patch } : p)) })
  }
  const updateShape = (shapeId: string, patch: Partial<Shape>) => {
    setEditState({ ...editState, shapes_l0: shapes.map((s) => (s.id === shapeId ? { ...s, ...patch } : s)) })
  }
  const moveAnnotation = (kind: AnnotationKind, id: string, move: LayerMove) => {
    const next = reorderAnnotation(pins, shapes, kind, id, move)
    setEditState({ ...editState, pins: next.pins, shapes_l0: next.shapes_l0 })
  }
  // Remove annotations from the step (saved with the step, like every other
  // edit here) and from the selection and the open row.
  const removeKeys = (keys: readonly string[]) => {
    const gone = new Set(keys)
    setEditState({ ...editState, ...removeAnnotations(pins, shapes, gone) })
    setSelectedKeys(selected.filter((k) => !gone.has(k)))
    if (openKey && gone.has(openKey)) setOpenKey(null)
  }
  const deleteSelected = () => {
    if (selected.length === 0) return
    // Several at once is easy to do by accident; one is undone by Cancel as
    // cheaply as it was done.
    if (selected.length > 1 && !confirm(t('adminTour.annot.deleteManyConfirm', { count: selected.length }))) return
    removeKeys(selected)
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

  const armedHint = addingPin
    ? `${t(`adminTour.pinShape.${pendingPinShape ?? 'pin'}`)}：${t('adminTour.clickCanvasToPlace')}`
    : addingShape === 'freehand'
    ? t('adminTour.dragCanvasToTrace')
    : addingShape === 'circle'
    ? t('adminTour.dragCanvasToDrawCircle')
    : addingShape
    ? t('adminTour.dragCanvasToDraw')
    : null

  const toolLabelStyle: React.CSSProperties = { fontSize: 11, fontWeight: 700, opacity: 0.7, minWidth: 48 }
  const pressedStyle = (on: boolean): React.CSSProperties => (on
    ? { fontWeight: 700, outline: '2px solid var(--color-brand-600)' }
    : {})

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
          <button type="button" onClick={() => onCopyToNext(selected)} disabled={!hasNext} title={hasNext ? undefined : t('adminTour.annot.noNextStep')}>
            {t('adminTour.copyToNextStep')}
          </button>
          <button type="button" onClick={deleteSelected}>{t('adminTour.annot.deleteSelected')}</button>
          <button type="button" onClick={() => setSelectedKeys([])}>{t('adminTour.annot.clearSelection')}</button>
        </div>
      )}

      {rows.length === 0 ? (
        <div style={{ fontSize: 12, opacity: 0.6, marginTop: 8 }}>{t('adminTour.annot.empty')}</div>
      ) : (
        <ul
          aria-label={t('adminTour.section.annotations')}
          style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, border: '1px solid var(--color-border)', borderRadius: 8, overflow: 'hidden' }}
        >
          {rows.map((row, i) => (
            <AnnotationRowItem
              key={row.key}
              t={t}
              row={row}
              first={i === 0}
              selected={selectedSet.has(row.key)}
              open={openKey === row.key}
              hasNext={hasNext}
              isTop={(layerPos.get(row.key) ?? 0) === layerOrder.length - 1}
              isBottom={(layerPos.get(row.key) ?? 0) === 0}
              onToggleSelected={() => toggleSelected(row.key)}
              onToggleOpen={() => setOpenKey(openKey === row.key ? null : row.key)}
              onDelete={() => removeKeys([row.key])}
              onMove={(m) => moveAnnotation(row.kind, row.item.id, m)}
              onCopyToNext={() => onCopyToNext([row.key])}
              updatePin={updatePin}
              updateShape={updateShape}
            />
          ))}
        </ul>
      )}
    </div>
  )
}

function rowColor(row: AnnotationRow): string {
  return row.kind === 'pin' ? resolvePinColor(row.item.color) : resolveShapeColor(row.item.stroke_color)
}

function rowKindLabel(t: T, row: AnnotationRow): string {
  if (row.kind === 'pin') return `${PIN_SHAPE_ICON[row.item.shape]} ${t(`adminTour.pinShape.${row.item.shape}`)}`
  const kind = normalizeShapeKind(row.item.kind)
  return `${SHAPE_KIND_ICON[kind]} ${t(`adminTour.shapeKind.${kind}`)}`
}

function AnnotationRowItem({
  t, row, first, selected, open, hasNext, isTop, isBottom,
  onToggleSelected, onToggleOpen, onDelete, onMove, onCopyToNext, updatePin, updateShape,
}: {
  t: T
  row: AnnotationRow
  first: boolean
  selected: boolean
  open: boolean
  hasNext: boolean
  isTop: boolean
  isBottom: boolean
  onToggleSelected: () => void
  onToggleOpen: () => void
  onDelete: () => void
  onMove: (m: LayerMove) => void
  onCopyToNext: () => void
  updatePin: (id: string, patch: Partial<PinItem>) => void
  updateShape: (id: string, patch: Partial<Shape>) => void
}) {
  const detailsId = React.useId()
  const labelText = (row.item.label || '').trim()
  const color = rowColor(row)
  return (
    <li
      style={{
        borderTop: first ? 'none' : '1px solid var(--color-border)',
        background: selected ? 'var(--color-brand-50, #ecfdf5)' : open ? 'var(--color-surface-muted)' : undefined,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', minHeight: 34, boxSizing: 'border-box' }}>
        <input
          type="checkbox"
          checked={selected}
          onChange={onToggleSelected}
          aria-label={t('adminTour.annot.select', { number: row.number })}
        />
        <IndexBadge label={row.number} bgColor={color} />
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-controls={detailsId}
          style={{
            flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6,
            background: 'transparent', border: 'none', padding: '4px 2px', cursor: 'pointer',
            font: 'inherit', fontSize: 12, color: 'inherit', textAlign: 'left',
          }}
        >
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

      {open && (
        <div id={detailsId} style={{ padding: '2px 8px 10px 36px', display: 'grid', gap: 8 }}>
          {row.kind === 'pin'
            ? <PinDetails t={t} pin={row.item} update={(patch) => updatePin(row.item.id, patch)} />
            : <ShapeDetails t={t} shape={row.item} update={(patch) => updateShape(row.item.id, patch)} />}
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

function ShapeDetails({ t, shape, update }: { t: T; shape: Shape; update: (patch: Partial<Shape>) => void }) {
  const kind = normalizeShapeKind(shape.kind)
  return (
    <>
      <ShapeStyleControls
        t={t}
        style={{ stroke_color: shape.stroke_color, fill_enabled: shape.fill_enabled, fill_opacity: shape.fill_opacity }}
        onChange={(patch) => update(patch)}
      />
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
// color as "#rrggbb"; the text field commits only a valid hex, on blur.
// `names` is the i18n key prefix of the preset names (`${names}.${preset}`).
export function ColorControls({
  t,
  color,
  names,
  pickerLabel,
  onChange,
  children,
}: {
  t: T
  color: string
  names: string
  pickerLabel: string
  onChange: (next: string) => void
  children?: React.ReactNode
}) {
  const [hexDraft, setHexDraft] = React.useState<string>('')
  React.useEffect(() => {
    setHexDraft(Object.prototype.hasOwnProperty.call(PIN_COLORS, color)
      ? PIN_COLORS[color as keyof typeof PIN_COLORS]
      : color || '')
  }, [color])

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
      <input
        type="color"
        value={isHexColor(hexDraft) ? hexDraft : resolvePinColor(color)}
        onChange={(e) => {
          const v = e.target.value
          setHexDraft(v)
          onChange(v)
        }}
        aria-label={pickerLabel}
        title={pickerLabel}
        style={{ width: 28, height: 24, border: '1px solid var(--color-border)', borderRadius: 4, padding: 0, background: 'transparent' }}
      />
      <input
        type="text"
        value={hexDraft}
        maxLength={32}
        placeholder="#rrggbb"
        aria-label={pickerLabel}
        onChange={(e) => setHexDraft(e.target.value)}
        onBlur={() => {
          if (isHexColor(hexDraft)) onChange(hexDraft.trim())
        }}
        style={{ width: 96, fontSize: 12, fontFamily: 'monospace' }}
      />
    </div>
  )
}

// Color / fill / opacity controls used in a shape's details.
function ShapeStyleControls({
  t,
  style,
  onChange,
}: {
  t: T
  style: { stroke_color: string; fill_enabled: boolean; fill_opacity: number }
  onChange: (patch: { stroke_color?: string; fill_enabled?: boolean; fill_opacity?: number }) => void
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

      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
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
      </div>
    </div>
  )
}
