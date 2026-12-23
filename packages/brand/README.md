# @prism/brand

Prism's logo and the icons of its apps. `src/` holds the logo's vector layers, which the design
system's logo and the icons are made from, and `icons/` the app icons that the builds and the
windows use: `icon-mac.png` with the margin, corners and shadow of Apple's icon grid, and
`icon.png`, a full-bleed circle for Windows and Linux.

Prism Host's icons are the same two with `host-` in front. They are drawn from Prism's own layers,
in the same colours, with a server under the prism to say that this is the host. Layers only Prism
Host uses start with `host-` too.

After changing a layer in `src/`, run `pnpm turbo icons -F @prism/brand` to render the icons
again with sharp, and commit them.
