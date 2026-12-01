"""Recognize one English scheduling phrase in a task title, in the planner's time zone."""
import calendar
import re
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from dateutil import rrule
from dateutil.parser import parserinfo

DAYS = {name.lower(): i for i, names in enumerate(parserinfo.WEEKDAYS) for name in names}
DAYS.update(tues=1, thur=3, thurs=3)
MONTHS = {name.lower(): i for i, names in enumerate(parserinfo.MONTHS, 1) for name in names}
MONTHS['sept'] = 9
DAY = '(?:' + '|'.join(sorted(DAYS, key=len, reverse=True)) + ')'
MONTH = '(?:' + '|'.join(sorted(MONTHS, key=len, reverse=True)) + ')'
NUMBER = r'(?:[12][0-9]|3[01]|[1-9])'


def ordinal(n):
    suffix = 'th' if 11 <= n <= 13 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')
    return f'{n}{suffix}'


ORD = '(?:' + '|'.join(ordinal(n) for n in range(1, 32)) + ')'
POSITION = r'(?:first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th)'
MONTH_DATE = rf'(?:(?:{ORD}|{NUMBER})\s+{MONTH}|{MONTH}\s+(?:{ORD}|{NUMBER}))'
WEEKDAYS = ('MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU')
CYCLE = {'day': 'daily', 'week': 'weekly', 'month': 'monthly', 'year': 'yearly'}
FREQ = {'daily': rrule.DAILY, 'weekly': rrule.WEEKLY, 'monthly': rrule.MONTHLY, 'yearly': rrule.YEARLY}
REPEAT = rf'''(?:every|ev)\s+(?:
    (?P<annual>{MONTH_DATE}) |
    (?P<nth>{POSITION})\s+(?P<nthday>{DAY})(?:\s+of\s+(?:the|each|every)\s+month)? |
    (?P<monthday>{ORD}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+){ORD})*|last\s+day)(?:\s+day)?(?:\s+of\s+(?:the|each|every)\s+month)? |
    (?P<alternate>other\s+)?(?P<days>{DAY}(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+){DAY})*) |
    (?P<work>weekdays?|workdays?) | (?P<quarter>quarter) |
    (?:(?P<interval>other|[1-9]\d?)\s+)?(?P<unit>day|week|month|year)s?
)'''
ONCE = rf'(?P<once>day\s+after\s+tomorrow|tomorrow|today|tod|tom|tmrw|next\s+(?:week|month|year)|(?:next\s+)?{DAY}|\d{{4}}-\d{{2}}-\d{{2}}|{MONTH_DATE}(?:(?:,\s*|\s+)(?P<year>[1-9]\d{{3}}))?|in\s+\d{{1,3}}\s+(?:day|week)s?)'
CLOCK = r'(?:noon|midnight|(?:[01]?\d|2[0-3])(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d|(?:[01]?\d|2[0-3]))'
DATE = rf'(?:{REPEAT}|(?P<freq>daily|weekly|monthly|yearly|quarterly)|{ONCE})'
CLEAR_CLOCK = r'(?:noon|midnight|\d{1,2}:[0-5]\d(?:\s*[ap]m)?|\d{1,2}\s*[ap]m)'
MATCH = re.compile(rf'(?<![\w/.-])(?:{DATE}(?:\s+(?:at\s+)?(?P<clock>{CLEAR_CLOCK})|\s+at\s+(?P<hour>{CLOCK}))?|at\s+(?P<only>{CLOCK})|(?P<bare>{CLEAR_CLOCK}))(?![\w:/-]|\.\w)', re.I | re.X)
MODIFIER = re.compile(rf'^\s*(?:[,/&-]\s*(?:\d|{DAY}\b|{MONTH}\b)|\b(?:starting|from|until|ending|except|for\s+\d|at\s+\d|[12]\d{{3}}|on\s+the|am|pm|of\s+(?:each|every|the)|{MONTH}|months?|years?|weeks?)\b)', re.I)


def month_day(text):
    words = text.split()
    if words[0] in MONTHS:
        words.reverse()
    return MONTHS[words[1]], int(re.match(r'\d+', words[0])[0])


def clock_time(raw):
    raw = re.sub(r'\s+', '', raw)
    if raw in ('noon', 'midnight'):
        return time(12 if raw == 'noon' else 0)
    match = re.fullmatch(r'(\d{1,2})(?::(\d{2}))?(am|pm)?', raw)
    hour, minutes, suffix = match.groups()
    hour = int(hour)
    if suffix:
        if not 1 <= hour <= 12:
            raise ValueError('Invalid 12-hour time')
        hour = hour % 12 + (12 if suffix == 'pm' else 0)
    return time(hour, int(minutes or 0))


def schedule_match(m, now):
    today = now.date()
    rule = {}
    raw_time = m['clock'] or m['hour'] or m['only'] or m['bare']
    clock = clock_time(raw_time.lower()) if raw_time else None
    if m['annual']:
        month, day = month_day(m['annual'].lower())
        date(2000, month, day)
        rule.update(frequency='yearly', months=[month], monthdays=[day])
    elif m['nth']:
        n = m['nth'].lower()
        words = ['first', 'second', 'third', 'fourth', 'fifth']
        index = -1 if n == 'last' else words.index(n) + 1 if n in words else int(n[0])
        rule.update(frequency='monthly', weekdays=[str(index) + WEEKDAYS[DAYS[m['nthday'].lower()]]])
    elif m['monthday']:
        day = m['monthday'].lower()
        rule.update(frequency='monthly', monthdays=[-1] if day.startswith('last') else list(map(int, re.findall(r'\d+', day))))
    elif m['days'] or m['work']:
        days = range(5) if m['work'] else [DAYS[d.lower()] for d in re.findall(DAY, m['days'], re.I)]
        rule.update(frequency='weekly', weekdays=list(dict.fromkeys(WEEKDAYS[d] for d in days)))
        if m['alternate']:
            if len(rule['weekdays']) != 1:
                raise ValueError('Expected one alternating weekday')
            rule['interval'] = 2
    elif m['quarter'] or (m['freq'] or '').lower() == 'quarterly':
        rule.update(frequency='monthly', interval=3)
    elif m['freq'] or m['unit']:
        rule['frequency'] = m['freq'].lower() if m['freq'] else CYCLE[m['unit'].lower()]
        if m['interval']:
            rule['interval'] = 2 if m['interval'].lower() == 'other' else int(m['interval'])

    day = today
    if rule:
        # Keep calendar dates independent of UTC. Include today unless the chosen time passed.
        anchor = today
        if m['alternate']:
            weekday = WEEKDAYS.index(rule['weekdays'][0])
            anchor += timedelta(days=((weekday - today.weekday()) % 7 or 7) + 7)
        series = rrule.rrule(FREQ[rule['frequency']], dtstart=datetime.combine(anchor, clock or time()),
                             interval=rule.get('interval', 1), bymonth=rule.get('months'),
                             bymonthday=rule.get('monthdays'), byweekday=rule_weekdays(rule))
        day = series.after(now.replace(tzinfo=None) if clock else datetime.combine(today, time()), inc=True).date()
    elif m['once']:
        raw = ' '.join(m['once'].lower().split())
        if raw in ('tomorrow', 'tom', 'tmrw', 'day after tomorrow'):
            day += timedelta(days=2 if raw.startswith('day') else 1)
        elif raw == 'next week':
            day += timedelta(days=7 - today.weekday())
        elif raw == 'next month':
            day = (today.replace(day=28) + timedelta(days=4)).replace(day=1)
        elif raw == 'next year':
            day = date(today.year + 1, 1, 1)
        elif raw.split()[-1] in DAYS:
            weekday = DAYS[raw.split()[-1]]
            delta = (weekday - today.weekday()) % 7
            if raw.startswith('next '):
                delta = 7 - today.weekday() + weekday
            day += timedelta(days=delta)
        elif raw.startswith('in '):
            _, n, unit = raw.split()
            day += timedelta(days=int(n) * (7 if unit.startswith('week') else 1))
        elif raw[:4].isdigit():
            day = date.fromisoformat(raw)
        elif raw not in ('today', 'tod'):
            month, num = month_day(re.sub(r',?\s*\d{4}$', '', raw) if m['year'] else raw)
            date(2000, month, num)
            if m['year']:
                day = date(int(m['year']), month, num)
            else:
                for year in range(today.year, today.year + 9):
                    if num <= calendar.monthrange(year, month)[1] and date(year, month, num) >= today:
                        day = date(year, month, num)
                        break
    elif clock < now.time():
        day += timedelta(days=1)
    if not clock:
        return day.isoformat(), rule or None
    local = datetime.combine(day, clock, now.tzinfo)
    if local.astimezone(timezone.utc).astimezone(now.tzinfo) != local:
        raise ValueError('Nonexistent local time')
    return local.isoformat(timespec='seconds'), rule or None


def rule_weekdays(rule):
    values = []
    for code in rule.get('weekdays', []):
        day = getattr(rrule, code[-2:])
        values.append(day(int(code[:-2])) if code[:-2] else day)
    return values or None


def rule_string(rule):
    if not rule:
        return None
    parts = ['FREQ=' + rule['frequency'].upper()]
    if rule.get('interval', 1) != 1:
        parts.append('INTERVAL=' + str(rule['interval']))
    for key, field in [('weekdays', 'BYDAY'), ('months', 'BYMONTH'), ('monthdays', 'BYMONTHDAY')]:
        if rule.get(key):
            parts.append(field + '=' + ','.join(map(str, rule[key])))
    return ';'.join(parts)


def parse_title(text, zone, now=None):
    """Offsets are UTF-16 code units, as used by Android EditText and browser inputs."""
    matches = list(MATCH.finditer(text))
    if len(matches) != 1:
        return None
    match = matches[0]
    before, after = text[:match.start()], text[match.end():]
    if before.endswith('{') or after.startswith('}'):
        return None
    if re.search(r'\b(?:every!?|ev|next|starting|until|ending)\s*$', before, re.I) or MODIFIER.match(after):
        return None
    # An unrecognized recurring expression must never degrade into a one-time date.
    if re.search(r'\b(?:every!?|ev)\s', before + ' ' + after, re.I):
        return None
    try:
        due, rule = schedule_match(match, (now or datetime.now(timezone.utc)).astimezone(ZoneInfo(zone)))
    except (ValueError, OverflowError):
        return None
    start = len(before.encode('utf-16-le', errors='surrogatepass')) // 2
    if not before.strip():
        after = re.sub(r'^\s*[,;:]\s*', '', after)
    if not after.strip():
        before = re.sub(r'[,;:]\s*$', '', before)
    left, right = before.rstrip(), after.lstrip()
    separator = ' ' if left and right and right[0] not in ',.!?;:' else ''
    title = left + separator + right
    return {'title': title.strip(),
            'start': start, 'end': start + len(match[0].encode('utf-16-le', errors='surrogatepass')) // 2,
            'due': due, 'recurrence': rule, 'rrule': rule_string(rule)}
