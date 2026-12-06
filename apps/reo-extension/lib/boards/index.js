/**
 * Adapters for the pages that list offers. The frame (lib/pick.js) knows nothing about a board's
 * markup; an adapter finds the cards and, on an open offer, the offer itself.
 *
 * @typedef {{ el: Element, url: string, title: string | null, company: string | null }} Card
 * @typedef {{ url: string, title: string | null, company: string | null, text: string, whole: boolean }} OpenOffer
 * @typedef {object} Adapter
 * @property {string} id
 * @property {(url: URL) => boolean} matches
 * @property {(root: ParentNode) => Card[]} cards
 * @property {(doc: Document, href?: string) => OpenOffer | null} [openOffer] the offer open in a
 *   pane on the page; `href` is the page's address (the document's own when left out)
 * @property {(doc: Document) => Element | null} [applyButton]
 */
import { justjoin } from "./justjoin.js"
import { linkedin } from "./linkedin.js"
import { theprotocol } from "./theprotocol.js"

export const ADAPTERS = [justjoin, theprotocol, linkedin]

/** @param {URL} url @returns {Adapter | null} */
export function adapterFor(url) {
  return ADAPTERS.find((adapter) => adapter.matches(url)) ?? null
}
