# Desktop icon assets

The ocean-blue tile and sea-glass whale fluke form the VCoder desktop mark.
`source/app.svg` is the editable master. Its `vcoder-mark` path also supplies
the monochrome menu-bar silhouette; do not edit exported PNGs independently.

Regenerate all assets from the repository root:

```sh
pnpm icons:desktop
```

- `icon.png` is the 1024px master export; ICNS, ICO and smaller PNGs are generated
  with the installed Tauri CLI for Dock, application and window icons.
- `trayTemplate.png` is 18px and `trayTemplate@2x.png` is 36px, with black RGB and
  transparent surroundings. Tauri explicitly loads the 36px image on macOS;
  template rendering supplies the appropriate menu-bar foreground color.
- `tray.png` is the 64px colored version for Windows/Linux, where macOS template
  tinting is unavailable.
- The generator also refreshes the legacy Electron icon resources.

After regeneration, rebuild the application with `pnpm package:app`. A running
application retains its existing icon until it is restarted.
