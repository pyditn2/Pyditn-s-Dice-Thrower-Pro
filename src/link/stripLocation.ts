/**
 * Removes a pairing link from the address before the router reads it. Imported for its side
 * effect, first in main.ts: the router's catch-all would otherwise swallow the path.
 */
import { stripLocationPairing } from './pairing'

stripLocationPairing(window.location, window.history)
