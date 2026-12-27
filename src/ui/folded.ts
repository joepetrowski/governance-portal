import { createContext } from "react"

/**
 * Whether what reads it is inside a panel that is folded, and so is on the page but not in view.
 * See `Fold`.
 */
export const FoldedContext = createContext(false)
