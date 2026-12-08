#!/usr/bin/env -S node --experimental-strip-types --no-warnings
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export type ToolSpec = boolean | string[] | { when?: string; fields?: string[] | true }

export type Config = {
  list: string
  defaultMessage: string
  footer: string
  exemptPaths: string[]
  events: Record<string, boolean>
  tools: Record<string, ToolSpec>
}

export type Entry = { pattern: string; regex: RegExp; message: string }

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export type HookInput = {
  hook_event_name?: string
  tool_name?: string
  tool_input?: { [key: string]: Json }
  last_assistant_message?: string
  transcript_path?: string
  agent_transcript_path?: string
}

type TranscriptEntry = {
  type?: string
  message?: { content?: Array<{ type?: string; text?: string }> }
}

type HookCommand = { type?: string; command?: string }
type HookGroup = { matcher?: string; hooks?: HookCommand[] }
type Settings = { hooks?: Record<string, HookGroup[]>; [key: string]: Json | Record<string, HookGroup[]> | undefined }

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const ROOT = resolve(dirname(SCRIPT_PATH), '..')
const CONFIG_PATH = resolve(process.env.SLOPSTOP_CONFIG ?? join(ROOT, 'config.json'))
const WORD_CHAR = '[\\p{L}\\p{N}_]'
const HOOK_EVENTS = ['PreToolUse', 'Stop', 'SubagentStop']
const RUNNER = 'node --experimental-strip-types --no-warnings'

export const DEFAULT_CONFIG: Config = {
  list: 'banned.txt',
  defaultMessage: 'you sound like a fucking asshole. do not write messages that sound like this',
  footer: 'no metaphors idiot, no personification idiot.',
  exemptPaths: ['banned.txt'],
  events: { Stop: true, SubagentStop: false },
  tools: {
    Write: ['content'],
    Edit: ['new_string'],
    MultiEdit: ['edits[].new_string'],
    NotebookEdit: ['new_source'],
    Bash: {
      when: '(git\\s+commit|gh\\s+(pr|issue|release)\\s+(create|edit|comment|review)|gh\\s+api|<<)',
      fields: ['command'],
    },
    AskUserQuestion: true,
    ExitPlanMode: ['plan'],
    Artifact: true,
    SendMessage: true,
    PushNotification: true,
    ReportFindings: true,
    'Agent|Task': false,
    'mcp__.*': true,
  },
}

export function loadConfig(path: string = CONFIG_PATH): Config {
  if (!existsSync(path)) return DEFAULT_CONFIG
  return { ...DEFAULT_CONFIG, ...JSON.parse(readFileSync(path, 'utf8')) }
}

const listFilePath = (config: Config, configPath: string = CONFIG_PATH): string =>
  resolve(dirname(configPath), config.list)

export function parseList(list: string, defaultMessage: string = DEFAULT_CONFIG.defaultMessage): Entry[] {
  const entries: Entry[] = []
  for (const line of list.split(/\r?\n/)) {
    const split = line.indexOf('|')
    let pattern = split === -1 ? line : line.slice(0, split)
    const message = (split === -1 ? '' : line.slice(split + 1)).trim() || defaultMessage
    if (!pattern) continue
    let flags = 'imu'
    if (pattern.startsWith('!')) {
      pattern = pattern.slice(1)
      flags = 'mu'
    }
    try {
      entries.push({
        pattern,
        message,
        regex: new RegExp(`(?<!${WORD_CHAR})(?:${pattern})(?!${WORD_CHAR})`, flags),
      })
    } catch (error) {
      process.stderr.write(`slopstop: invalid pattern ${JSON.stringify(pattern)}: ${error}\n`)
    }
  }
  return entries
}

export function violations(text: string, entries: Entry[]): string[] {
  return entries
    .filter((entry) => entry.regex.test(text))
    .map((entry) => `Banned term "${entry.pattern}": ${entry.message}`)
}

function collectStrings(value: Json | undefined, out: string[]): void {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, out)
  else if (value && typeof value === 'object') for (const item of Object.values(value)) collectStrings(item, out)
}

function collectPath(value: Json | undefined, segments: string[], out: string[]): void {
  if (segments.length === 0) return collectStrings(value, out)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const [head, ...rest] = segments
  if (head.endsWith('[]')) {
    const items = value[head.slice(0, -2)]
    if (Array.isArray(items)) for (const item of items) collectPath(item, rest, out)
    return
  }
  collectPath(value[head], rest, out)
}

export function specFor(config: Config, tool: string): ToolSpec {
  for (const [key, spec] of Object.entries(config.tools)) {
    if (new RegExp(`^(?:${key})$`).test(tool)) return spec
  }
  return false
}

export function toolTexts(input: HookInput, config: Config, configPath: string = CONFIG_PATH): string[] {
  const spec = specFor(config, input.tool_name ?? '')
  if (spec === false) return []
  const toolInput = input.tool_input ?? {}
  const target = toolInput.file_path ?? toolInput.notebook_path
  if (typeof target === 'string') {
    const exempt = config.exemptPaths.map((path) => resolve(dirname(configPath), path))
    if (exempt.includes(resolve(target))) return []
  }
  const { when, fields } = spec === true ? { when: undefined, fields: true as const } : Array.isArray(spec) ? { when: undefined, fields: spec } : spec
  const all: string[] = []
  collectStrings(toolInput, all)
  if (when && !new RegExp(when).test(all.join('\n'))) return []
  if (fields === undefined || fields === true) return all
  const out: string[] = []
  for (const field of fields) collectPath(toolInput, field.split('.'), out)
  return out
}

function lastAssistantText(input: HookInput): string {
  if (typeof input.last_assistant_message === 'string') return input.last_assistant_message
  const path = input.agent_transcript_path ?? input.transcript_path
  if (!path || !existsSync(path)) return ''
  let text = ''
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    let entry: TranscriptEntry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    if (entry.type !== 'assistant') continue
    for (const part of entry.message?.content ?? []) {
      if (part.type === 'text' && typeof part.text === 'string') text = part.text
    }
  }
  return text
}

function runHook(): void {
  const config = loadConfig()
  const listPath = listFilePath(config)
  if (!existsSync(listPath)) return
  const raw = readFileSync(0, 'utf8')
  const input: HookInput = raw ? JSON.parse(raw) : {}
  const entries = parseList(readFileSync(listPath, 'utf8'), config.defaultMessage)
  const event = input.hook_event_name ?? ''

  if (event === 'PreToolUse') {
    const found = violations(toolTexts(input, config).join('\n'), entries)
    if (found.length === 0) return
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: `${found.join('\n')}\n${config.footer}`,
        },
      }),
    )
    return
  }

  if (!config.events[event]) return
  const found = violations(lastAssistantText(input), entries)
  if (found.length === 0) return
  process.stderr.write(`${found.join('\n')}\n${config.footer}\n`)
  process.exit(2)
}

function readLines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/).filter((line) => line !== '') : []
}

const patternOf = (line: string): string => {
  const split = line.indexOf('|')
  return split === -1 ? line : line.slice(0, split)
}

function add(pattern: string | undefined, message: string): void {
  if (!pattern) fail('usage: slopstop add <pattern> [message]')
  const config = loadConfig()
  if (parseList(pattern, config.defaultMessage).length === 0) process.exit(1)
  const listPath = listFilePath(config)
  const line = `${pattern}|${message}`
  const lines = readLines(listPath)
  const index = lines.findIndex((existing) => patternOf(existing) === pattern)
  if (index === -1) lines.push(line)
  else lines[index] = line
  writeFileSync(listPath, `${lines.join('\n')}\n`)
  console.log(`${index === -1 ? 'added' : 'updated'} ${pattern}`)
}

function remove(patterns: string[]): void {
  if (patterns.length === 0) fail('usage: slopstop remove <pattern>...')
  const listPath = listFilePath(loadConfig())
  const lines = readLines(listPath)
  const kept = lines.filter((line) => !patterns.includes(patternOf(line)))
  const missing = patterns.filter((pattern) => !lines.some((line) => patternOf(line) === pattern))
  writeFileSync(listPath, kept.length ? `${kept.join('\n')}\n` : '')
  console.log(`removed ${lines.length - kept.length}`)
  if (missing.length) fail(`not in list: ${missing.join(', ')}`)
}

function toggle(name: string | undefined, enabled: boolean): void {
  if (!name) fail(`usage: slopstop ${enabled ? 'enable' : 'disable'} <Stop|SubagentStop|tool name or regex>`)
  const config = loadConfig()
  if (name in config.events || name === 'Stop' || name === 'SubagentStop') {
    config.events = { ...config.events, [name]: enabled }
  } else if (!enabled) {
    config.tools = { ...config.tools, [name]: false }
  } else if (!config.tools[name]) {
    config.tools = { ...config.tools, [name]: true }
  }
  writeFileSync(CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`)
  console.log(`${name} ${enabled ? 'enabled' : 'disabled'}`)
}

function check(files: string[]): void {
  const config = loadConfig()
  const entries = parseList(readFileSync(listFilePath(config), 'utf8'), config.defaultMessage)
  const sources = files.length ? files : ['-']
  let failed = false
  for (const source of sources) {
    const text = readFileSync(source === '-' ? 0 : source, 'utf8')
    for (const found of violations(text, entries)) {
      failed = true
      console.log(`${source}: ${found}`)
    }
  }
  if (failed) process.exit(1)
}

function install(args: string[]): void {
  const scope = args[0]
  if (scope !== '--user' && scope !== '--project') fail('usage: slopstop install --user | --project <dir>')
  const base = scope === '--user' ? join(homedir(), '.claude') : join(resolve(args[1] ?? '.'), '.claude')
  const target = join(base, 'slopstop')
  mkdirSync(join(target, 'hooks'), { recursive: true })
  copyFileSync(SCRIPT_PATH, join(target, 'hooks', 'slopstop.ts'))
  const config = loadConfig()
  if (!existsSync(join(target, 'slopstop.json'))) {
    writeFileSync(join(target, 'slopstop.json'), `${JSON.stringify({ ...config, list: 'banned.txt' }, null, 2)}\n`)
  }
  if (!existsSync(join(target, 'banned.txt')) && existsSync(listFilePath(config))) {
    copyFileSync(listFilePath(config), join(target, 'banned.txt'))
  }

  const script =
    scope === '--user' ? '"$HOME/.claude/slopstop/hooks/slopstop.ts"' : '"$CLAUDE_PROJECT_DIR/.claude/slopstop/hooks/slopstop.ts"'
  const command = `${RUNNER} ${script}`
  const settingsPath = join(base, 'settings.json')
  let settings: Settings = {}
  if (existsSync(settingsPath)) {
    try {
      settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    } catch (error) {
      fail(`could not parse ${settingsPath} (${error}). Add this command to PreToolUse (matcher "*"), Stop, and SubagentStop by hand:\n${command}`)
    }
  }
  const hooks = settings.hooks ?? {}
  for (const event of HOOK_EVENTS) {
    const groups = (hooks[event] ?? [])
      .map((group) => ({ ...group, hooks: (group.hooks ?? []).filter((hook) => !String(hook.command ?? '').includes('slopstop.ts')) }))
      .filter((group) => group.hooks.length > 0)
    groups.push({ ...(event === 'PreToolUse' ? { matcher: '*' } : {}), hooks: [{ type: 'command', command }] })
    hooks[event] = groups
  }
  settings.hooks = hooks
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
  console.log(`installed to ${target}, hooks registered in ${settingsPath}`)
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

function cli(args: string[]): void {
  const [command, ...rest] = args
  switch (command) {
    case undefined:
    case 'hook':
      return runHook()
    case 'add':
      return add(rest[0], rest.slice(1).join(' '))
    case 'remove':
      return remove(rest)
    case 'list':
      return void process.stdout.write(readFileSync(listFilePath(loadConfig()), 'utf8'))
    case 'enable':
      return toggle(rest[0], true)
    case 'disable':
      return toggle(rest[0], false)
    case 'check':
      return check(rest)
    case 'install':
      return install(rest)
    default:
      fail('usage: slopstop [hook | add <pattern> [message] | remove <pattern>... | list | enable <name> | disable <name> | check [file...] | install --user | --project <dir>]')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) cli(process.argv.slice(2))
