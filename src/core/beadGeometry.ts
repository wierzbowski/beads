// How beads are drawn, shared by the canvas views and the Worker's Share Image.

// World units; beads are slightly taller than wide, like Delicas on a loom.
export const BEAD_W = 10;
export const BEAD_H = 12;
export const GAP = 1.5;
export const CELL_W = BEAD_W + GAP;
export const CELL_H = BEAD_H + GAP;
export const BEAD_RADIUS = 2.5;
export const LIGHT_OUTLINE = '#a8a39a';
// The app background (--bg in style.css), for images that need an opaque one.
export const APP_BACKGROUND = '#f4f3f1';
