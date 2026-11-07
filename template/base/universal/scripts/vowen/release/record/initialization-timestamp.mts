interface UtcTimestampInterval {
  earliest: number
  latest: number
}

export function parseUtcTimestampInterval(
  value: string,
): UtcTimestampInterval | undefined {
  // Parses ISO calendar fields, optional milliseconds, and a fixed timezone.
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{3}))?(Z|[+-]\d{2}:\d{2})$/u.exec(
      value,
    )
  if (!match) {
    return undefined
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const millisecond = Number(match[7] ?? '0')
  const localDate = new Date(0)
  localDate.setUTCFullYear(year, month - 1, day)
  localDate.setUTCHours(hour, minute, second, millisecond)
  const localEarliest = localDate.getTime()
  const normalized = localDate.toISOString()
  const localRepresentation = `${value.slice(0, 19)}${match[7] ? `.${match[7]}` : ''}Z`
  if (
    match[7] === undefined
      ? normalized.slice(0, 19) !== value.slice(0, 19)
      : normalized !== localRepresentation
  ) {
    return undefined
  }
  const zone = match[8]
  if (!zone) {
    return undefined
  }
  let offsetMinutes = 0
  if (zone !== 'Z') {
    const offsetHours = Number(zone.slice(1, 3))
    const offsetRemainder = Number(zone.slice(4, 6))
    if (offsetHours > 23 || offsetRemainder > 59) {
      return undefined
    }
    const direction = zone.startsWith('+') ? 1 : -1
    offsetMinutes = direction * (offsetHours * 60 + offsetRemainder)
  }
  const earliest = localEarliest - offsetMinutes * 60_000
  return {
    earliest,
    latest: earliest + (match[7] === undefined ? 999 : 0),
  }
}

export function timestampCouldBeAtOrAfter(
  candidate: string,
  lowerBound: string,
): boolean {
  const candidateInterval = parseUtcTimestampInterval(candidate)
  const lowerBoundInterval = parseUtcTimestampInterval(lowerBound)
  return (
    candidateInterval !== undefined &&
    lowerBoundInterval !== undefined &&
    candidateInterval.latest >= lowerBoundInterval.earliest
  )
}
