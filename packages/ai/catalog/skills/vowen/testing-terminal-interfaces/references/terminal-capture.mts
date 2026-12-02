import {
  createAnimatedSvg,
  screenshotSvg,
  type TestTerminal,
  type Cell,
  type Cursor,
} from '@termless/core'
import { optimize, type Plugin } from 'svgo'

export function terminalSize(
  output: Pick<NodeJS.WriteStream, 'columns' | 'rows'> = process.stdout,
  env: NodeJS.ProcessEnv = process.env,
) {
  const dimension = (
    actual: number | undefined,
    configured: string | undefined,
    fallback: number,
  ) => {
    for (const value of [
      actual,
      configured === undefined ? undefined : Number(configured),
    ]) {
      if (Number.isSafeInteger(value) && value! > 0 && value! <= 1000) {
        return value!
      }
    }
    return fallback
  }
  return {
    cols: dimension(output.columns, env.COLUMNS, 100),
    rows: dimension(output.rows, env.LINES, 30),
  }
}

export function contentRows(lines: Cell[][], cursor: Cursor, padding = 0) {
  const background = lines[0]?.[0]?.bg
  const sameBackground = (cell: Cell) =>
    cell.bg?.r === background?.r &&
    cell.bg?.g === background?.g &&
    cell.bg?.b === background?.b
  let last = cursor.visible ? cursor.row : -1
  for (let row = lines.length - 1; row > last; row -= 1) {
    if (
      lines[row].some(
        cell =>
          cell.char.trim() !== '' ||
          cell.inverse ||
          (Boolean(cell.underline) && cell.underline !== 'none') ||
          !sameBackground(cell),
      )
    ) {
      last = row
      break
    }
  }
  return Math.min(lines.length, Math.max(1, last + 1 + padding))
}

export function captureFrame(terminal: TestTerminal, duration = 700) {
  const lines = structuredClone(terminal.getRows())
  const cursor = structuredClone(terminal.getCursor())
  return {
    lines,
    cursor,
    duration,
    usedRows: contentRows(lines, cursor),
    cols: terminal.cols,
  }
}
export type CapturedFrame = ReturnType<typeof captureFrame>

export function frameSvg(frame: CapturedFrame, rows = frame.usedRows) {
  // Crop the captured cell grid, never resize the running terminal: resizing
  // would reflow content and move fixed footers before the screenshot is taken.
  const terminal = {
    getRows: () => frame.lines.slice(0, rows),
    getCursor: () => frame.cursor,
  } as TestTerminal
  return screenshotSvg(terminal, {
    cellWidth: 9.6,
    fontSize: 14,
    cellHeight: 20,
    padding: 18,
    windowBar: 'colorful',
    borderRadius: 12,
    fontFamily: "'SF Mono', 'Cascadia Code', monospace",
    theme: { background: '#0c171e' },
  })
}

export function staticSvg(frame: CapturedFrame) {
  return optimize(frameSvg(frame), {
    plugins: [
      {
        name: 'preset-default',
        params: { overrides: { convertPathData: { floatPrecision: 3 } } },
      },
    ],
  }).data
}

export function normalizeKeyframes(css: string) {
  // Termless 0.11.0 joins keyframe blocks with semicolons. Browsers can discard
  // subsequent blocks, leaving playback stuck on frame zero. Only normalize
  // separators between percentage blocks; declarations and SVG text stay intact.
  return css.replace(/}\s*;\s*(?=\d+(?:\.\d+)?%\s*\{)/g, '} ')
}

export function systemFontAnimation(): Plugin {
  // Match static captures: use the viewer's monospace fallback, rather than
  // embedding the animation encoder's multi-megabyte font collection.
  return {
    name: 'system-font-animation',
    fn: () => ({
      element: {
        enter(node, parent) {
          if (node.name === 'style') {
            for (const child of node.children) {
              if (child.type === 'text') {
                child.value = normalizeKeyframes(child.value)
              }
            }
          }
          if (
            node.name === 'style' &&
            node.children.every(
              child =>
                child.type === 'text' && /^\s*@font-face/.test(child.value),
            )
          ) {
            parent.children = parent.children.filter(child => child !== node)
          }
        },
      },
    }),
  }
}

export function animatedSvg(frames: CapturedFrame[]) {
  if (!frames.length) {
    throw new Error('Animation needs at least one captured frame')
  }
  if (
    frames.some(
      frame =>
        frame.cols !== frames[0].cols ||
        frame.lines.length !== frames[0].lines.length,
    )
  ) {
    throw new Error('Record each terminal size as a separate animation')
  }
  // All frames share the largest occupied height, so playback never clips a
  // later frame or jumps between differently sized viewports.
  const rows = Math.max(...frames.map(frame => frame.usedRows))
  return optimize(
    createAnimatedSvg(
      frames.map(frame => ({
        svg: frameSvg(frame, rows),
        duration: frame.duration,
      })),
    ),
    {
      plugins: [
        systemFontAnimation(),
        {
          name: 'preset-default',
          params: {
            overrides: {
              cleanupIds: false,
              mergePaths: false,
              removeHiddenElems: false,
              inlineStyles: false,
              minifyStyles: false,
              collapseGroups: false,
              convertPathData: { floatPrecision: 3 },
            },
          },
        },
      ],
    },
  ).data
}
