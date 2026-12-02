# SVG optimization

Use SVGO's [`convertPathData` plugin](https://svgo.dev/docs/plugins/convertPathData/) when generating or updating SVG assets, especially collections of logos and icons. It reduces path data by rounding numbers, choosing shorter path commands, and removing redundant commands, separators, and zeros. For example, straight lines can use `H` or `V` instead of `L`.

Pin SVGO as a development dependency and run it in the asset generation step so repeated builds produce the same optimized output. The default preset already includes `convertPathData`; configure its override instead of adding the plugin a second time.

```js
import { optimize } from 'svgo'

const result = optimize(sourceSvg, {
  multipass: true,
  plugins: [
    {
      name: 'preset-default',
      params: {
        overrides: {
          convertPathData: { floatPrecision: 3 },
        },
      },
    },
  ],
})
```

`floatPrecision` controls decimal places. Start with the default of 3, or preserve an existing precision that has been visually verified. Lower precision can distort small curves, strokes, and logo details. Compare the original and optimized rendering at normal and enlarged sizes before reducing it. Preserve required IDs, accessibility labels, gradients, and any path data that must remain exact; adjust the preset or disable the plugin for those assets when necessary.

Measure bytes before and after optimization on the actual asset collection. Savings vary with the source paths; a percentage reported for another logo collection is not a prediction for this repository. Keep the source, configuration, and visual checks reproducible. Do not hand-edit generated optimized output.
