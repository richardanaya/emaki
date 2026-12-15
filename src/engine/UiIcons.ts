/**
 * Engine-level interface glyphs.
 *
 * Every point-and-click game needs the same handful of verbs, so the engine
 * ships its own pixel-art icon set instead of depending on each game's art:
 * crisp, low colour, readable at 24px and at cursor size, and drawn straight
 * onto the canvas in the palette the caller hands it.
 *
 * '.' transparent   '#' outline   'X' body   'o' light   (grids are 12x12)
 */
export type UiIconKind =
  | 'walk'
  | 'hand'
  | 'look'
  | 'talk'
  | 'flirt'
  | 'item'
  | 'bag'
  | 'settings'
  | 'hint'
  | 'locked';

const ICONS: Record<UiIconKind, string[]> = {
  // Boot: the classic "walk" glyph, also used for the walk cursor.
  walk: [
    '............',
    '....#####...',
    '...#XXXXX#..',
    '...#X###X#..',
    '...#XXXXX#..',
    '...#XXXXX#..',
    '...#XXXXX#..',
    '...#XXXXXX#.',
    '..#XXXXXXX#.',
    '..#########.',
    '............',
    '............'
  ],
  look: [
    '............',
    '............',
    '...######...',
    '..#oooooo#..',
    '.#ooo##ooo#.',
    '.#ooo##ooo#.',
    '..#oooooo#..',
    '...######...',
    '............',
    '............',
    '............',
    '............'
  ],
  hand: [
    '............',
    '...#.#.#....',
    '..#o#o#o#...',
    '..#ooooo#...',
    '..#ooooo#...',
    '..#ooooo#...',
    '..#ooooo#...',
    '..#ooooo#...',
    '...#####....',
    '............',
    '............',
    '............'
  ],
  talk: [
    '............',
    '..#######...',
    '.#ooooooo#..',
    '#oXooXooXo#.',
    '#ooooooooo#.',
    '.#ooooooo#..',
    '..#######...',
    '...#.......',
    '..#........',
    '............',
    '............',
    '............'
  ],
  // Kiss / flirt: engine fallback for games that ship no icon art.
  flirt: [
    '............',
    '..##....##..',
    '.#XX####XX#.',
    '#XXXXXXXXXX#',
    '#XXX#XX#XXX#',
    '.#XXXXXXXX#.',
    '.#XXX##XXX#.',
    '..#XXXXXX#..',
    '...######...',
    '............',
    '............',
    '............'
  ],
  item: [
    '............',
    '....#####...',
    '...#XXXXX#..',
    '..#XX###XX#.',
    '.#XXXXXXXXX#',
    '..#XX###XX#.',
    '...#XXXXX#..',
    '....#####...',
    '............',
    '............',
    '............',
    '............'
  ],
  bag: [
    '............',
    '....#####...',
    '...#XXXXX#..',
    '..#########.',
    '.#XXXXXXXX#.',
    '.#XXX###XX#.',
    '.#XXXXXXXX#.',
    '.#XXXXXXXX#.',
    '..########..',
    '............',
    '............',
    '............'
  ],
  settings: [
    '............',
    '...#.....#..',
    '..###...###.',
    '..#########.',
    '.#XX#####XX#',
    '.#XXXXXXXXX#',
    '.#XX#####XX#',
    '..#########.',
    '..###...###.',
    '...#.....#..',
    '............',
    '............'
  ],
  hint: [
    '............',
    '...######...',
    '..#oooooo#..',
    '.#oo####oo#.',
    '.#oo#..#oo#.',
    '....#..#oo#.',
    '.....##oo#..',
    '.....#oo#...',
    '.....####...',
    '.....#oo#...',
    '.....####...',
    '............'
  ],
  locked: [
    '............',
    '....#####...',
    '...#.....#..',
    '...#.....#..',
    '..#########.',
    '..#########.',
    '..###XXX###.',
    '..#########.',
    '..#########.',
    '............',
    '............',
    '............'
  ]
};

export interface UiIconPalette {
  outline: string;
  body: string;
  light: string;
}

/**
 * Draw an icon centred on (cx, cy) at roughly `size` pixels tall.
 * `pixel` lets the caller keep icons on the same pixel grid as the UI.
 */
export function drawUiIcon(
  ctx: CanvasRenderingContext2D,
  kind: UiIconKind,
  cx: number,
  cy: number,
  size: number,
  palette: UiIconPalette
): void {
  const rows = ICONS[kind] ?? ICONS.item;
  const height = rows.length;
  const width = Math.max(...rows.map((r) => r.length));
  const pixel = Math.max(1, Math.round(size / height));
  const x0 = Math.round(cx - (width * pixel) / 2);
  const y0 = Math.round(cy - (height * pixel) / 2);

  for (let r = 0; r < height; r++) {
    const row = rows[r];
    for (let c = 0; c < row.length; c++) {
      const ch = row[c];
      if (ch === '.') continue;
      ctx.fillStyle =
        ch === '#' ? palette.outline : ch === 'o' ? palette.light : palette.body;
      ctx.fillRect(x0 + c * pixel, y0 + r * pixel, pixel, pixel);
    }
  }
}

/** Does the engine have a glyph for this verb? */
export function hasUiIcon(kind: string): kind is UiIconKind {
  return kind in ICONS;
}
