# Image optimization

`pnpm lint` checks tracked PNG, JPEG, JPEG XL, and SVG assets. `pnpm lint:fix` tries lossless SVG and JPEG XL optimization, plus progressively stronger PNG/JPEG compression. A candidate is kept only when it is smaller and passes the shared RGB, alpha, and pixel-difference comparison. The original stays intact when no candidate passes.

JPEG XL optimization uses the pinned `cjxl` minimum declared in `.config/external-tools.json`. A repository that tracks JPEG XL assets must provision that tool on developer and CI machines.

Binary images cannot contain a useful source comment. For an image that cannot be reduced safely, add its repository-relative path and a short reason to `.config/image-optimization.json`:

```json
{
  "$schema": "./image-optimization.schema.json",
  "ignores": [
    {
      "path": "assets/brand-mark.png",
      "reason": "The palette and transparency make smaller encodings visibly different."
    }
  ]
}
```

Each path must name an existing PNG, JPEG, JPEG XL, or SVG asset. Duplicate, missing, malformed, or stale entries fail lint; remove an entry when its asset is removed or becomes safely optimizable. Keep the reason specific to the failed visual comparison.
