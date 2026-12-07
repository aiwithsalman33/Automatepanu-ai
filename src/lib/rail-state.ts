/**
 * Desktop sidebar collapsed / expanded. The choice lives in localStorage
 * and as data-rail="collapsed" on <html>, set before first paint by the
 * boot script in src/app/layout.tsx, so the layout never jumps. CSS reads
 * the attribute: globals.css narrows --rail-w, and the sidebar hides its
 * labels with the `in-data-[rail=collapsed]:` variant.
 */
export const RAIL_KEY = 'rail-collapsed';
