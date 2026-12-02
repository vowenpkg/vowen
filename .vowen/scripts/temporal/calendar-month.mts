function calendarMonthLength(year: number, month: number): number {
  if (month === 2) {
    return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

function calendarDateError(isoDate: string): RangeError {
  return new RangeError(
    'Cannot add a calendar month.\n' +
      'Where: addCalendarMonth input.\n' +
      `Saw ${JSON.stringify(isoDate)}; wanted a valid YYYY-MM-DD ISO calendar date.\n` +
      'Fix: provide a valid date with a four-digit year.',
  )
}

export function addCalendarMonth(isoDate: string): string {
  if (typeof isoDate !== 'string') {
    throw new TypeError(
      'Cannot add a calendar month.\n' +
        'Where: addCalendarMonth input.\n' +
        `Saw ${typeof isoDate}; wanted a date string.\n` +
        'Fix: provide a YYYY-MM-DD ISO calendar date.',
    )
  }
  if (isoDate.length !== 10 || !/^\d{4}-\d{2}-\d{2}$/u.test(isoDate)) {
    throw calendarDateError(isoDate)
  }
  const year = Number(isoDate.slice(0, 4))
  const month = Number(isoDate.slice(5, 7))
  const day = Number(isoDate.slice(8, 10))
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > calendarMonthLength(year, month)
  ) {
    throw calendarDateError(isoDate)
  }
  const nextYear = year + (month === 12 ? 1 : 0)
  if (nextYear > 9999) {
    throw new RangeError(
      'Cannot represent the next calendar month.\n' +
        'Where: addCalendarMonth result.\n' +
        'Saw a year beyond 9999; wanted a four-digit ISO year.\n' +
        'Fix: provide a date before December 9999.',
    )
  }
  const nextMonth = month === 12 ? 1 : month + 1
  const nextDay = Math.min(day, calendarMonthLength(nextYear, nextMonth))
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`
}
