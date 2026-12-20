import { createContext } from 'react'

// A colour code typed into a colour box is applied on Enter or when the box
// loses focus. Until then it is an edit that closing the tab, reloading or
// going Back would lose, so each box reports whether it holds one (by an id
// of its own) and the tour editor counts it as unsaved. Outside the editor
// nothing listens.
export type ReportColorDraft = (box: string, pending: boolean) => void
export const ColorDraftContext = createContext<ReportColorDraft | null>(null)
