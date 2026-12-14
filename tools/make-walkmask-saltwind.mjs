// Regenerates public/games/saltwind/assets/scenes/shipwreck_shore_walkmask.png
//
// The beach mask is authored by hand as polygons in 320x200 logical space (the
// Nano Banana backdrop's walkable sand, the wet-sand strip along the surf, the
// gravel path under the cliff stairs, and the staircase itself), then rasterised
// and closed/opened by 1px so the A* grid has no pinholes.
//
//   node tools/make-walkmask-saltwind.mjs /tmp/walkmask.pgm
//   magick /tmp/walkmask.pgm -depth 8 -define png:color-type=0 \
//     public/games/saltwind/assets/scenes/shipwreck_shore_walkmask.png
//
import fs from 'fs';
const W = 320, H = 200;
// Walkable polygons in 320x200 logical space (union). Beach sand band, waterline
// strip, sandy path under the stairs, and the staircase itself.
const polys = {
  beach: [[96,110],[120,104],[150,102],[178,100],[198,103],[208,112],[214,124],[215,134],
          [206,138],[196,142],[188,148],[184,156],[176,162],[160,163],[140,164],[126,160],
          [112,152],[104,140],[100,124]],
  left:  [[118,158],[122,168],[124,178],[126,188],[128,198],[130,200],[140,200],[138,190],
          [136,180],[132,170],[128,160],[122,154]],
  path:  [[236,140],[248,138],[256,136],[264,146],[274,156],[282,166],[288,176],[286,186],
          [278,196],[270,200],[252,200],[240,194],[230,186],[220,178],[212,168],[206,158],
          [202,148],[208,142],[216,138],[226,137]],
  stairA:[[250,140],[262,130],[272,120],[280,110],[288,100],[294,92],[300,86],[296,80],
          [286,88],[278,96],[270,106],[262,116],[252,126],[246,136],[246,142]],
  stairB:[[286,90],[292,86],[280,76],[268,68],[256,62],[246,56],[238,50],[232,54],
          [240,60],[252,66],[262,72],[272,80],[280,86]],
  landing:[[256,72],[288,76],[292,84],[284,88],[266,86],[256,80]]
};
function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const grid = new Uint8Array(W * H);
for (const poly of Object.values(polys)) {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (grid[y * W + x]) continue;
    if (inPoly(x + 0.5, y + 0.5, poly)) grid[y * W + x] = 255;
  }
}
// 1px closing (fills pinholes) then 1px opening (removes specks)
const tmp = new Uint8Array(W * H);
const morph = (src, dst, keep) => {
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let on = 0, total = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;
      total++;
      if (src[ny * W + nx]) on++;
    }
    dst[y * W + x] = keep === 'on' ? (on === total ? 255 : 0) : (on > 0 ? 255 : 0);
  }
};
morph(grid, tmp, 'any'); morph(tmp, grid, 'all');
morph(grid, tmp, 'all'); morph(tmp, grid, 'any');
const header = Buffer.from(`P5\n${W} ${H}\n255\n`, 'ascii');
const out = process.argv[2] || '/tmp/walkmask.pgm';
fs.writeFileSync(out, Buffer.concat([header, Buffer.from(grid)]));
console.log('wrote', out);
