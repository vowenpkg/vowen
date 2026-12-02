import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { openScratchRenderer } from '../../../../../../../.vowen/scripts/ai/browser/scratch-renderer.mts'

const { values } = parseArgs({
  options: {
    owner: { type: 'string' },
    out: { type: 'string' },
    help: { type: 'boolean' },
  },
})
const usage = 'prepare-badge.mts --owner GITHUB_LOGIN --out NEW_FILE.png'
if (values.help) {
  console.log(usage)
  process.exit(0)
}
if (!values.owner || !/^[a-z0-9-]+$/i.test(values.owner) || !values.out)
  throw new Error(usage)
const url = execFileSync(
  'gh',
  ['api', 'users/' + values.owner, '--jq', '.avatar_url'],
  { encoding: 'utf8' },
).trim()
const response = await fetch(url)
if (!response.ok)
  throw new Error('GitHub avatar download failed: ' + response.status)
const mime = response.headers.get('content-type')
if (!mime?.startsWith('image/'))
  throw new Error('Expected a GitHub profile image.')
const photo =
  'data:' +
  mime +
  ';base64,' +
  Buffer.from(await response.arrayBuffer()).toString('base64')
const overlay = await readFile(
  new URL(
    '../../../../../../../template/base/universal/assets/vowen/robot-face.svg',
    import.meta.url,
  ),
)
const session = await openScratchRenderer()
try {
  await session.page.goto('about:blank')
  const result = await session.page.evaluate(
    async ({ photo, robot }: { photo: string; robot: string }) => {
      const load = async (src: string) => {
        const image = new Image()
        image.src = src
        await image.decode()
        return image
      }
      const [avatar, sticker] = await Promise.all([load(photo), load(robot)])
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 200
      const ctx = canvas.getContext('2d')!
      const size = Math.min(avatar.width, avatar.height)
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, 200, 200)
      ctx.drawImage(
        avatar,
        (avatar.width - size) / 2,
        (avatar.height - size) / 2,
        size,
        size,
        0,
        0,
        200,
        200,
      )
      const corners = [
        [2, 2],
        [197, 2],
        [2, 197],
        [197, 197],
      ].map(([x, y]) => ctx.getImageData(x, y, 1, 1).data)
      const color =
        '#' +
        [0, 1, 2]
          .map(channel =>
            corners
              .map(c => c[channel])
              .sort((a, b) => a - b)[1]
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')
      const pixels = ctx.getImageData(0, 0, 200, 200).data
      const background = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16))
      const face = 112
      const contour = 6
      const footprint = face + 2 * contour
      const left = canvas.width - 8 - footprint
      const upper = 4
      const lower = canvas.height - footprint - upper
      const layer = document.createElement('canvas')
      layer.width = layer.height = footprint * 2
      const paint = layer.getContext('2d')!
      paint.scale(2, 2)
      for (let step = 0; step < 24; step++) {
        const angle = (step * Math.PI) / 12
        paint.drawImage(
          sticker,
          contour * (1 + Math.cos(angle)),
          contour * (1 + Math.sin(angle)),
          face,
          face,
        )
      }
      paint.globalCompositeOperation = 'source-in'
      paint.fillStyle = 'white'
      paint.fillRect(0, 0, footprint, footprint)
      paint.globalCompositeOperation = 'source-over'
      paint.drawImage(sticker, contour, contour, face, face)
      const mask = paint.getImageData(0, 0, layer.width, layer.height).data
      function activity(top: number) {
        let score = 0
        for (let y = 0; y < footprint; y++) {
          for (let x = 0; x < footprint; x++) {
            const alpha = mask[(2 * y * layer.width + 2 * x) * 4 + 3] / 255
            const offset = ((top + y) * canvas.width + left + x) * 4
            for (let c = 0; c < 3; c++) {
              const value = pixels[offset + c]
              score +=
                alpha *
                (Math.abs(value - pixels[offset + c + 4]) +
                  Math.abs(value - pixels[offset + c + canvas.width * 4]) +
                  0.15 * Math.abs(value - background[c]))
            }
          }
        }
        return score
      }
      const top = activity(upper) < activity(lower) ? upper : lower
      const placement = top === upper ? 'top-right' : 'bottom-right'
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(layer, left, top, footprint, footprint)
      return {
        color,
        placement,
        png: canvas.toDataURL('image/png').split(',')[1],
      }
    },
    { photo, robot: 'data:image/svg+xml;base64,' + overlay.toString('base64') },
  )
  await writeFile(values.out, Buffer.from(result.png, 'base64'), { flag: 'wx' })
  console.log(values.out, result.placement, result.color)
} finally {
  await session.close()
}
