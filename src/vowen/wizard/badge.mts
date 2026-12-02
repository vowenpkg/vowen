import { ui } from './ui.mts'
import { statusColors, statusBackgrounds, type StatusKind } from './model.mts'

// A filled, one-row badge stays compact alongside its menu label.
export function StatusBadge(status: () => { kind: StatusKind; label: string }) {
  return ui(
    'box',
    () => ({
      id: 'setup-status-badge',
      width: status().label.length + 2,
      height: 1,
      border: false,
      backgroundColor: statusBackgrounds[status().kind],
      paddingLeft: 1,
      paddingRight: 1,
    }),
    ui('text', () => ({
      content: status().label.toLowerCase(),
      fg: statusColors[status().kind],
      bg: statusBackgrounds[status().kind],
      height: 1,
    })),
  )
}
