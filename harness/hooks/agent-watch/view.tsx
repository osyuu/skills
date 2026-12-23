import type { Elements, RenderElement } from 'claude-code'

import type { FileTab, Tab, View } from '../../types'
import type { ActionEntry, AgentView, ChangeEntry, Doubt, FileView, GapEntry, Line, Side, TaskView, Watch, Withheld } from './model'
import { changesOf } from './model'
import { neighbours, tabId } from './tabs'

type Kit = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button' | 'Code'>
export type Counts = { added: number; removed: number }

export type Acts = {
  toggle: (key: string) => Promise<unknown>
  show: (tab: Tab) => Promise<unknown>
  /** In place of the tab on screen. */
  step: (tab: Tab) => Promise<unknown>
  back: () => Promise<unknown>
  close: (id: string) => Promise<unknown>
  /** Changes what the tab on screen shows. */
  turn: (to: Partial<Pick<FileTab, 'page' | 'isProcess'>>) => Promise<unknown>
}

/** What every screen has to admit about the record as a whole. */
export type Status = {
  isGit: boolean
  hasBackground: boolean
  /** Why nothing is recorded at all, or why the disk refuses the record. */
  failure?: string
  isUnsaved: boolean
}

/** One drawing carries 100,000 characters in all; the diff leaves room for the rest of the screen. */
const PAGE_CHARS = 40_000
const LINE_CHARS = 4_000
const LINES_SHOWN = 200

const WITHHELD: Record<Withheld, string> = {
  secret: '機密檔：只記錄有改動，不保存內容',
  binary: '二進位檔：只記錄有改動，不保存內容',
  large: '超過 1 MB：只記錄有改動，不保存內容',
  missing: '內容沒有保存，git 裡也找不到',
}
const DOUBTS: Record<Doubt, string> = {
  overlap: '兩個以上 agent 的指令同時在跑',
  background: '有背景程式或外部工具在跑',
  'no-command': '沒有對應的指令，也可能是你自己改的',
  unconfirmed: '有個看似只讀檔的指令可能改了它',
  'after-edit': '檔案剛被編輯工具改過，之後又變了，可能是格式化 hook',
}

/** Characters that act on a terminal, or that reorder the text around them, are drawn as visible marks. */
export const visible = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000B-\u001F]/g, char => String.fromCharCode(0x2400 + char.charCodeAt(0)))
    .replace(/[\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, char => `<U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}>`)

const clock = (at: number) => {
  const date = new Date(at)
  return [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, '0')).join(':')
}

const shortened = (line: string) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…（這行還有 ${line.length - LINE_CHARS} 個字沒顯示）` : line)

/** Splits hunks into pages that each parse alone: a hunk too long for one page goes on under a header of its own. */
export const pages = (diff: string, limit = PAGE_CHARS): string[] => {
  const found: string[] = []
  let page = ''
  let body: string[] = []
  let size = 0
  let [from, to] = [0, 0]

  const endPart = () => {
    if (body.length === 0) return
    const old = body.filter(line => /^[ -]/.test(line)).length
    const now = body.filter(line => /^[ +]/.test(line)).length
    const part = `@@ -${from},${old} +${to},${now} @@\n${body.join('\n')}\n`
    if (page !== '' && page.length + part.length > limit) {
      found.push(page)
      page = ''
    }
    page += part
    from += old
    to += now
    body = []
    size = 0
  }

  for (const raw of diff.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw)
    if (header) {
      endPart()
      from = Number(header[1])
      to = Number(header[2])
    } else if (raw !== '') {
      const line = shortened(visible(raw))
      if (size + line.length > limit && !line.startsWith('\\')) endPart()
      body.push(line)
      size += line.length + 1
    }
  }
  endPart()
  if (page !== '') found.push(page)
  return found
}

const split = (path: string) => {
  const cut = path.lastIndexOf('/')
  return { name: path.slice(cut + 1), folder: path.slice(0, cut) }
}

const folderIn = (folder: string, projectDir: string) =>
  folder === projectDir ? '' : folder.startsWith(`${projectDir}/`) ? folder.slice(projectDir.length + 1) : folder

const fate = (file: { before: Side; after: Side }) => (file.after === null ? '已刪除' : file.before === null ? '新增' : '')

const sizeText = (withheld: Withheld | undefined, counts: Counts | undefined) => (withheld ? '不顯示內容' : counts ? `+${counts.added} −${counts.removed}` : '行數讀不出來')

const gapText = (gap: GapEntry) =>
  `⚠ ${gap.to === undefined ? `${clock(gap.at)} 起可能有漏，還沒恢復` : `${clock(gap.at)} 到 ${clock(gap.to)} 可能有漏`}（${visible(gap.reason)}）`

const Notices = ({ Box, Text }: Kit, status: Status, gaps: readonly GapEntry[]) => (
  <Box flexDirection="column">
    {status.failure !== undefined && <Text color="error">⚠ 沒有在記錄：{visible(status.failure)}</Text>}
    {status.isUnsaved && <Text color="error">⚠ 紀錄存不進磁碟，關掉這個 session 就會不見</Text>}
    {gaps.map(gap => (
      <Text color="warning">{gapText(gap)}</Text>
    ))}
    {!status.isGit && <Text color="warning">這不是 git 專案：用指令改的檔案不會列出</Text>}
    {status.hasBackground && <Text color="warning">有背景程式在跑：這段時間用指令改的檔案，會不確定是誰改的</Text>}
  </Box>
)

/** The tabs live in the pane: Claude Code brings none of its own to the front, short of taking the whole window. */
export const TabStrip = ({ Box, Text, Button }: Kit, { tabs, shown }: View, acts: Acts) => {
  if (tabs.length === 0) return undefined
  const label = (text: string, isShown: boolean) => (isShown ? <Text bold inverse>{` ${text} `}</Text> : <Text dimColor>{` ${text} `}</Text>)
  return (
    <Box flexWrap="wrap" columnGap={1}>
      <Button key="tab:list" plain onPress={() => acts.back()}>{label('改動', shown === null)}</Button>
      {tabs.map(tab => {
        const id = tabId(tab)
        return (
          <Box>
            <Button key={`tab:${id}`} plain onPress={() => acts.show(tab)}>{label(tab.kind === 'test' ? '測試失敗' : visible(split(tab.path).name), shown === id)}</Button>
            <Button key={`close:${id}`} plain dimColor onPress={() => acts.close(id)}>{'✕ '}</Button>
          </Box>
        )
      })}
    </Box>
  )
}

export type ListProps = {
  watch: Watch
  status: Status
  open: readonly string[]
  projectDir: string
  seen: Readonly<Record<string, number>>
  /** undefined: git could not count them. */
  countsOf: (file: FileView) => Counts | undefined
}

const doubtText = (change: ChangeEntry, watch: Watch) => {
  const running = (change.running ?? []).map(id => watch.names.get(id) ?? id)
  return `${DOUBTS[change.doubt ?? 'no-command']}。當時在跑：${running.length > 0 ? visible(running.join('、')) : '沒有 agent'}`
}

const fileRow = (kit: Kit, task: string | null, file: FileView, props: ListProps, acts: Acts) => {
  const { Text, Button } = kit
  const { name, folder } = split(file.path)
  const mark = fate({ before: file.segments[0]!.before, after: file.segments.at(-1)!.after })
  const withheld = file.segments.find(one => one.withheld)?.withheld
  const tab: Tab = { kind: 'file', task, path: file.path, page: 0 }
  const isSeen = props.seen[tabId(tab)] === file.lastAt
  return (
    <Button key={tabId(tab)} plain onPress={() => acts.show(tab)}>
      {isSeen ? '  ✓ ' : '    '}<Text dimColor={isSeen}>{visible(name)}</Text>  {[sizeText(withheld, props.countsOf(file)), mark].filter(Boolean).join(' ')}
      {(file.isSharedWithAgent || (file.isSharedWithUnknown && task !== null)) && <Text color="warning">  ⚠ 別人也改過</Text>}
      <Text dimColor>  {visible(folderIn(folder, props.projectDir))}</Text>
    </Button>
  )
}

const fileRows = (kit: Kit, task: string | null, files: FileView[], props: ListProps, acts: Acts) => {
  const { Box, Button } = kit
  const main = files.filter(file => file.place === 'project')
  const others = files.filter(file => file.place !== 'project')
  const key = `others:${task ?? ''}`
  const isOpen = props.open.includes(key)
  return (
    <Box flexDirection="column">
      {main.map(file => fileRow(kit, task, file, props, acts))}
      {others.length > 0 && (
        <Button key={key} plain dimColor onPress={() => acts.toggle(key)}>
          {`    ${isOpen ? '▾' : '▸'} 其他 ${others.length} 個檔案（被忽略或在專案外）`}
        </Button>
      )}
      {isOpen && others.map(file => fileRow(kit, task, file, props, acts))}
    </Box>
  )
}

const intentLine = ({ Text }: Kit, task: TaskView) => (
  <Text>
    <Text bold>{visible(task.title)}</Text>
    {task.isIntent && <Text dimColor> AI</Text>}
  </Text>
)

const failedButton = ({ Text, Button }: Kit, task: TaskView, acts: Acts) =>
  task.failedTest && (
    <Button key={`test:${task.id}`} plain onPress={() => acts.show({ kind: 'test', task: task.id })}>
      <Text color="error">✗ 測試失敗</Text>
    </Button>
  )

export const FileList = (kit: Kit, props: ListProps, acts: Acts): RenderElement => {
  const { Box, Text, Button } = kit
  const { watch, open } = props
  const past = watch.gaps.filter(gap => gap.to !== undefined)
  return (
    <Box flexDirection="column">
      {Notices(kit, props.status, watch.gaps.filter(gap => gap.to === undefined))}
      {watch.tasks.length + watch.unknown.length === 0 && props.status.failure === undefined && <Text dimColor>還沒有改動</Text>}
      {watch.tasks.map((task, n) => {
        // The one at work and the latest stand open; a press turns any of them round.
        const key = `task:${task.id}:${task.isRunning || n === 0 ? 'shut' : 'open'}`
        const isOpen = (task.isRunning || n === 0) !== open.includes(key)
        return (
          <Box flexDirection="column">
            <Button key={`task:${task.id}`} plain onPress={() => acts.toggle(key)}>
              {isOpen ? '▾ ' : '▸ '}{task.isRunning && <Text color="success">● </Text>}{intentLine(kit, task)}
            </Button>
            {/* On a line of its own: beside a long title it is pushed off the pane. */}
            {task.failedTest && <Box paddingLeft={4}>{failedButton(kit, task, acts)}</Box>}
            {isOpen && fileRows(kit, task.id, task.files, props, acts)}
          </Box>
        )
      })}
      {watch.unknown.length > 0 && (
        <Box flexDirection="column">
          <Text color="warning">？ 不確定是誰改的</Text>
          {fileRows(kit, null, watch.unknown, props, acts)}
        </Box>
      )}
      {/* A gap that is over needs nothing done: every session taken up again has one. */}
      {past.length > 0 && <Text dimColor>{gapText(past.at(-1)!)}{past.length > 1 ? `，另外還有 ${past.length - 1} 段` : ''}</Text>}
    </Box>
  )
}

const actionDetail = ({ Box, Text }: Kit, action: ActionEntry) => (
  <Box flexDirection="column">
    {action.description !== undefined && <Text dimColor>{'     '}自述：{visible(action.description)}</Text>}
    {action.read !== undefined && <Text>{'     '}{visible(action.read)}</Text>}
    {action.isCommandWithheld && <Text color="warning">{'     '}{action.isCommandWithheld === 'unchecked' ? '指令裡的路徑沒能全部檢查，所以原文沒有保存' : '指令提到機密檔，原文可能含內容，沒有保存'}；要看請到對話紀錄</Text>}
    {action.command !== undefined && <Text>{'     $ '}{visible(action.command)}</Text>}
  </Box>
)

const Activity = (kit: Kit, lines: Line[], open: readonly string[], acts: Acts) => {
  const { Box, Text, Button } = kit
  return (
    <Box flexDirection="column">
      {lines.length === 0 && <Text dimColor>沒有活動紀錄</Text>}
      {lines.map(line => {
        const key = `line:${line.key}`
        return (
          <Box flexDirection="column">
            <Button key={key} plain onPress={() => acts.toggle(key)}>
              <Text dimColor>{clock(line.at)}</Text> {visible(line.text)}
            </Button>
            {open.includes(key) && line.actions.map(action => actionDetail(kit, action))}
          </Box>
        )
      })}
    </Box>
  )
}

const Prompt = ({ Box, Text, Button }: Kit, text: string | undefined, open: readonly string[], acts: Acts) => {
  if (text === undefined) return <Text dimColor>沒有記錄到任務內容</Text>
  const isOpen = open.includes('prompt')
  return (
    <Box flexDirection="column">
      <Text {...(!isOpen && { maxLines: 6 })}>{visible(text)}</Text>
      {(text.length > 300 || text.split('\n').length > 6) && (
        <Button key="prompt" onPress={() => acts.toggle('prompt')}>{isOpen ? '收起任務' : '看完整任務'}</Button>
      )}
    </Box>
  )
}

export type AgentDetailProps = { watch: Watch; status: Status; agent: AgentView; open: readonly string[] }

export const AgentDetail = (kit: Kit, { watch, status, agent, open }: AgentDetailProps, acts: Acts): RenderElement => {
  const { Box, Text, Button } = kit
  const isWhole = open.includes('all-lines') || agent.lines.length <= LINES_SHOWN
  return (
    <Box flexDirection="column" gap={1}>
      <Button key="diff" onPress={() => acts.turn({ isProcess: false })}>回到 diff</Button>
      <Text bold>{visible(agent.name)}{agent.isWorktree ? '（獨立 worktree）' : ''}{agent.isRunning ? '' : '（已結束）'}</Text>
      {Notices(kit, status, watch.gaps)}
      <Box flexDirection="column">
        <Text bold>任務</Text>
        {Prompt(kit, agent.prompts.at(-1)?.text, open, acts)}
      </Box>
      <Box flexDirection="column">
        <Text bold>紀錄到的事實</Text>
        {agent.facts.map(fact => <Text>・{fact}</Text>)}
        <Text dimColor>看不到：Bash 改的被忽略檔案、專案外檔案、內嵌 repo 裡的檔案</Text>
      </Box>
      <Box flexDirection="column">
        <Text bold>最後的總結（自述）</Text>
        {agent.answer ? <Text>{visible(agent.answer.text)}</Text> : <Text dimColor>還沒有總結</Text>}
      </Box>
      <Box flexDirection="column">
        <Text bold>活動紀錄</Text>
        {!isWhole && <Button key="all-lines" onPress={() => acts.toggle('all-lines')}>{`顯示更早的 ${agent.lines.length - LINES_SHOWN} 項`}</Button>}
        {Activity(kit, isWhole ? agent.lines : agent.lines.slice(-LINES_SHOWN), open, acts)}
      </Box>
    </Box>
  )
}

/** One part of the diff area: a run of changes that join, or a single change. */
export type DiffPart = { title: string; pages: string[]; note?: string }

export type FileDetailProps = {
  watch: Watch
  tab: FileTab
  task: TaskView | undefined
  file: FileView
  parts: DiffPart[]
  projectDir: string
}

const partTitle = (before: Side, after: Side, from: number, to: number) =>
  [clock(from) === clock(to) ? clock(from) : `${clock(from)} 到 ${clock(to)}`, fate({ before, after }), before && after && before.oid === after.oid ? '內容和開始時相同' : ''].filter(Boolean).join('　')

/** What the diff area shows for a file; `diffOf` answers the hunks between two contents. */
export const partsOf = async (file: FileView, diffOf: (store: string, before: Side, after: Side) => Promise<string>): Promise<DiffPart[]> =>
  Promise.all(
    file.segments.map(async ({ changes, store, before, after, withheld }) => {
      const title = partTitle(before, after, changes[0]!.at, changes.at(-1)!.at)
      if (withheld) return { title, pages: [], note: WITHHELD[withheld] }
      try {
        const found = pages(await diffOf(store, before, after))
        const isMode = before?.oid === after?.oid && before?.mode !== after?.mode
        return { title, pages: found, ...(found.length === 0 && { note: isMode ? '只改了檔案權限' : '沒有內容差異' }) }
      } catch (error) {
        return { title, pages: [], note: `讀不到這段 diff：${error instanceof Error ? error.message : String(error)}` }
      }
    }),
  )

export const FileDetail = (kit: Kit, props: FileDetailProps, acts: Acts): RenderElement => {
  const { Box, Text, Button, Code } = kit
  const { watch, tab, task, file, parts } = props
  const { name, folder } = split(file.path)
  const sheets = parts.flatMap((part): { part: DiffPart; source?: string }[] => (part.pages.length === 0 ? [{ part }] : part.pages.map(source => ({ part, source }))))
  const page = Math.min(tab.page, sheets.length - 1)
  const sheet = sheets[page]!
  const { at, total, previous, next } = neighbours(watch, tabId(tab))

  return (
    <Box flexDirection="column">
      <Box flexDirection="column">
        <Box gap={2}>
          {previous ? <Button key="file:previous" plain onPress={() => acts.step(previous)}>‹ 上一個</Button> : <Text dimColor>‹ 上一個</Text>}
          {next ? <Button key="file:next" plain onPress={() => acts.step(next)}>下一個 ›</Button> : <Text dimColor>下一個 ›</Text>}
          {at >= 0 && <Text dimColor>{at + 1}/{total}</Text>}
          <Text dimColor>{visible([folderIn(folder, props.projectDir), name].filter(Boolean).join('/'))}</Text>
        </Box>
        {task ? <Box flexDirection="column">{intentLine(kit, task)}{failedButton(kit, task, acts)}</Box> : <Text color="warning">？ 不確定是誰改的：{doubtText(changesOf(file).at(-1)!, watch)}</Text>}
        {(file.isSharedWithAgent || (task && file.isSharedWithUnknown)) && <Text color="warning">⚠ 別人也改過這個檔案，不在下面的 diff 裡</Text>}
      </Box>
      <Box flexDirection="column">
        {parts.length > 1 && <Text color="warning">中間別人也改過這個檔案，所以分成 {parts.length} 段</Text>}
        {(parts.length > 1 || sheet.source === undefined) && <Text dimColor>{sheet.part.title}</Text>}
        {sheet.source === undefined ? <Text>{visible(sheet.part.note ?? '')}</Text> : <Code format="diff" path={file.path} source={sheet.source} />}
        {sheets.length > 1 && (
          <Box gap={1}>
            <Text>第 {page + 1} 頁，共 {sheets.length} 頁</Text>
            {page > 0 && <Button key="previous" onPress={() => acts.turn({ page: page - 1 })}>上一頁</Button>}
            {page < sheets.length - 1 && <Button key="next" onPress={() => acts.turn({ page: page + 1 })}>下一頁</Button>}
          </Box>
        )}
      </Box>
      {task && <Button key="agent" dimColor onPress={() => acts.turn({ isProcess: true })}>看過程</Button>}
    </Box>
  )
}

export const TestDetail = (kit: Kit, task: TaskView, action: ActionEntry): RenderElement => {
  const { Box, Text } = kit
  const label = action.labels.findLast(one => one.kind === 'test')
  const names = action.failedTests ?? []
  return (
    <Box flexDirection="column" gap={1}>
      {intentLine(kit, task)}
      <Box flexDirection="column">
        <Text color="error">✗ {clock(action.at)} 的測試失敗{label?.kind === 'test' && label.failures ? `，${label.failures} 個沒過` : ''}</Text>
        {names.map(name => <Text>・{visible(name)}</Text>)}
        {names.length === 0 && <Text dimColor>輸出裡認不出是哪個測試</Text>}
      </Box>
      {action.command !== undefined && <Text dimColor maxLines={3}>$ {visible(action.command)}</Text>}
    </Box>
  )
}
