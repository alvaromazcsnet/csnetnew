// Bricolage Grotesque with its width axis, so headings can use the SemiCondensed width the brand asks for.
// The packaged CSS only exposes weight, so the width-axis file is registered here.
import bricolageWdth from '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wdth-normal.woff2?url';

export function loadFonts(): void {
  if (typeof FontFace === 'undefined') return;
  const face = new FontFace('Bricolage Grotesque', `url(${bricolageWdth}) format('woff2')`, {
    weight: '200 800',
    stretch: '75% 100%',
    display: 'swap',
  });
  face
    .load()
    .then((loaded) => document.fonts.add(loaded))
    .catch(() => undefined);
}
