import type { Elements, RenderElement, SessionMessage } from 'claude-code'

import type { Detail } from '../types'
import type { ActionEntry, AgentView, ChangeEntry, Doubt, FileView, GapEntry, Line, Side, Watch, Withheld } from './model'
import { changesOf } from './model'

type Kit = Pick<Elements['terminal'], 'Box' | 'Text' | 'Button' | 'Code'>
export type Counts = { added: number; removed: number }

export type Acts = {
  toggle: (key: string) => Promise<unknown>
  show: (detail: Detail) => Promise<unknown>
}

/** What every screen has to admit about the record as a whole. */
export type Status = {
  isGit: boolean
  hasPending: boolean
  hasBackground: boolean
  /** Why nothing is recorded at all, or why the disk refuses the record. */
  failure?: string
  isUnsaved: boolean
}

/** One drawing carries 100,000 characters in all; the diff leaves room for the rest of the screen. */
const PAGE_CHARS = 40_000
const LINE_CHARS = 4_000
const LINES_SHOWN = 200
const LINES_BEFORE = 8

const WITHHELD: Record<Withheld, string> = {
  secret: '機密檔：只記錄有改動，不保存內容',
  binary: '二進位檔：只記錄有改動，不保存內容',
  large: '超過 1 MB：只記錄有改動，不保存內容',
  missing: '內容沒有保存，git 裡也找不到',
}
const DOUBTS: Record<Doubt, string> = {
  overlap: '兩個以上 agent 的指令同時在跑',
  background: '有背景指令或外部工具在跑',
  'no-command': '沒有對應的指令，也可能是你自己改的',
  unconfirmed: '有個指令當成唯讀略過，但它可能寫了檔案',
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

/** What the agent wrote in the same turn just before a tool call; undefined when the transcript no longer has it. */
export const saidBefore = (rows: readonly SessionMessage[], action: string): string | undefined => {
  let at = rows.findIndex(row => row.toolUses.some(use => use.tool_use_id === action))
  if (at < 0) return undefined
  for (; at >= 0; at -= 1) {
    const row = rows[at]!
    if (row.role === 'assistant' && row.text.trim() !== '') return row.text
    if (row.role === 'user' && (row.toolResults ?? []).length === 0) return ''
  }
  return ''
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
  `⚠ ${gap.to === undefined ? `${clock(gap.at)} 起的紀錄不完整，還沒恢復` : `${clock(gap.at)} 到 ${clock(gap.to)} 的紀錄不完整`}（${visible(gap.reason)}）`

const Notices = ({ Box, Text }: Kit, watch: Watch, status: Status) => (
  <Box flexDirection="column">
    {status.failure !== undefined && <Text color="error">⚠ 沒有在記錄：{visible(status.failure)}</Text>}
    {status.isUnsaved && <Text color="error">⚠ 紀錄寫不進磁碟，這個 session 關掉後會遺失</Text>}
    {watch.gaps.map(gap => (
      <Text color="warning">{gapText(gap)}</Text>
    ))}
    {!status.isGit && <Text color="warning">這不是 git 專案：只追蹤編輯工具，Bash 改的檔案不會列出</Text>}
    {status.hasPending && <Text dimColor>有指令正在執行，它改的檔案要等結束才會列出</Text>}
    {status.hasBackground && <Text color="warning">有背景指令或外部工具在跑：這段時間 Bash 的改動都列為來源不明</Text>}
  </Box>
)

export type ListProps = { watch: Watch; status: Status; open: readonly string[]; projectDir: string; /** undefined: git could not count them. */ countsOf: (file: FileView) => Counts | undefined }

const fileRow = (kit: Kit, group: string | null, file: FileView, props: ListProps, acts: Acts) => {
  const { Box, Text, Button } = kit
  const { name, folder } = split(file.path)
  const segment = file.segments.at(-1)!
  const mark = fate({ before: file.segments[0]!.before, after: segment.after })
  const withheld = file.segments.find(one => one.withheld)?.withheld
  const warnings = [...(file.isSharedWithAgent ? ['另一個 agent 也改過'] : []), ...(file.isSharedWithUnknown && group !== null ? ['也有來源不明的改動'] : [])]
  const last = changesOf(file).at(-1)!
  return (
    <Box flexDirection="column" paddingLeft={3}>
      <Button key={`file:${group ?? ''}:${file.path}`} plain onPress={() => acts.show({ kind: 'file', agent: group, path: file.path, change: null, page: 0 })}>
        {visible(name)}  {[mark, sizeText(withheld, props.countsOf(file))].filter(Boolean).join(' ')}
        {warnings.length > 0 && <Text color="warning">  ⚠ {warnings.join('、')}</Text>}
        <Text dimColor>  {visible(folderIn(folder, props.projectDir))}</Text>
      </Button>
      {group === null && <Text dimColor>{'  '}{doubtText(last, props.watch)}</Text>}
    </Box>
  )
}

const doubtText = (change: ChangeEntry, watch: Watch) => {
  const running = (change.running ?? []).map(id => watch.names.get(id) ?? id)
  return `${DOUBTS[change.doubt ?? 'no-command']}。當時在跑：${running.length > 0 ? visible(running.join('、')) : '沒有 agent'}`
}

const fileRows = (kit: Kit, group: string | null, files: FileView[], props: ListProps, acts: Acts) => {
  const { Box, Button } = kit
  const main = files.filter(file => file.place === 'project')
  const others = files.filter(file => file.place !== 'project')
  const key = `others:${group ?? ''}`
  const isOpen = props.open.includes(key)
  return (
    <Box flexDirection="column">
      {main.map(file => fileRow(kit, group, file, props, acts))}
      {others.length > 0 && (
        <Button key={key} plain dimColor onPress={() => acts.toggle(key)}>
          {`   ${isOpen ? '▾' : '▸'} 其他 ${others.length} 個檔案（被忽略或在專案外）`}
        </Button>
      )}
      {isOpen && others.map(file => fileRow(kit, group, file, props, acts))}
    </Box>
  )
}

const nothingText = (agent: AgentView) => `${agent.noChange}${agent.unknownNearby > 0 ? '（但它在跑時有來源不明的改動）' : ''}`

export const FileList = (kit: Kit, props: ListProps, acts: Acts): RenderElement => {
  const { Box, Text, Button } = kit
  const { watch, open } = props
  return (
    <Box flexDirection="column">
      {Notices(kit, watch, props.status)}
      {watch.agents.length === 0 && props.status.failure === undefined && <Text dimColor>記錄中，還沒有任何活動</Text>}
      {watch.agents.map(agent => {
        const key = `agent:${agent.id}`
        const isOpen = agent.isRunning || open.includes(key)
        const summary = agent.files.length === 0 ? nothingText(agent) : `${agent.files.length} 個檔案`
        const name = `${visible(agent.name)}${agent.isWorktree ? '（獨立 worktree）' : ''}`
        return (
          <Box flexDirection="column">
            <Box>
              {agent.isRunning ? <Text color="success">● </Text> : (
                <Button key={`toggle:${agent.id}`} plain onPress={() => acts.toggle(key)}>{isOpen ? '▾ ' : '▸ '}</Button>
              )}
              <Button key={key} plain onPress={() => acts.show({ kind: 'agent', agent: agent.id })}>
                {agent.isRunning ? name : `${name}（已結束，${summary}）`}
              </Button>
            </Box>
            {isOpen && agent.files.length === 0 && <Text dimColor>{'   '}{nothingText(agent)}</Text>}
            {isOpen && fileRows(kit, agent.id, agent.files, props, acts)}
          </Box>
        )
      })}
      {watch.unknown.length > 0 && (
        <Box flexDirection="column">
          <Text color="warning">？ 來源不明</Text>
          {fileRows(kit, null, watch.unknown, props, acts)}
        </Box>
      )}
      <Text dimColor>看不到：Bash 改的被忽略檔案、專案外檔案、內嵌 repo 裡的檔案</Text>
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
      <Text bold>{visible(agent.name)}{agent.isWorktree ? '（獨立 worktree）' : ''}{agent.isRunning ? '' : '（已結束）'}</Text>
      {Notices(kit, watch, status)}
      <Box flexDirection="column">
        <Text bold>任務</Text>
        {Prompt(kit, agent.prompts.at(-1)?.text, open, acts)}
      </Box>
      <Box flexDirection="column">
        <Text bold>紀錄到的事實</Text>
        {agent.facts.map(fact => <Text>・{fact}</Text>)}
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
  status: Status
  agent: AgentView | undefined
  file: FileView
  detail: Extract<Detail, { kind: 'file' }>
  parts: DiffPart[]
  /** The agent's words just before the change; undefined when they cannot be found. */
  said: string | undefined
  open: readonly string[]
  projectDir: string
}

const partTitle = (before: Side, after: Side, from: number, to: number) =>
  [clock(from) === clock(to) ? clock(from) : `${clock(from)} 到 ${clock(to)}`, fate({ before, after }), before && after && before.oid === after.oid ? '內容和開始時相同' : ''].filter(Boolean).join('　')

/** What the diff area shows for a selection; `diffOf` answers the hunks between two contents. */
export const partsOf = async (file: FileView, change: number | null, diffOf: (store: string, before: Side, after: Side) => Promise<string>): Promise<DiffPart[]> => {
  const one = change === null ? undefined : changesOf(file)[change]
  const picked = one ? [{ changes: [one], store: one.store, before: one.before, after: one.after, withheld: one.withheld }] : file.segments
  return Promise.all(
    picked.map(async ({ changes, store, before, after, withheld }) => {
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
}

export const FileDetail = (kit: Kit, props: FileDetailProps, acts: Acts): RenderElement => {
  const { Box, Text, Button, Code } = kit
  const { watch, agent, file, detail, parts, open } = props
  const { name, folder } = split(file.path)
  const changes = changesOf(file)
  const picked = (detail.change === null ? undefined : changes[detail.change]) ?? changes.at(-1)!
  const sheets = parts.flatMap((part): { part: DiffPart; source?: string }[] => (part.pages.length === 0 ? [{ part }] : part.pages.map(source => ({ part, source }))))
  const page = Math.min(detail.page, sheets.length - 1)
  const sheet = sheets[page]!
  const startedAt = agent?.lines.flatMap(line => line.actions).find(action => action.id === picked.action)?.at ?? picked.at
  const earlier = (agent?.lines ?? []).filter(line => line.at < startedAt)
  const pick = (change: number | null, at = 0) => acts.show({ ...detail, change, page: at })

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="column">
        <Text bold>{visible(name)}　<Text dimColor>{visible(folderIn(folder, props.projectDir))}</Text></Text>
        <Text>{agent ? `${visible(agent.name)} 的改動` : '來源不明的改動'}</Text>
        {(file.isSharedWithAgent || (agent && file.isSharedWithUnknown)) && <Text color="warning">⚠ {file.isSharedWithAgent ? '另一個 agent 也改過這個檔案' : '這個檔案也有來源不明的改動'}，不在下面的 diff 裡</Text>}
      </Box>
      {Notices(kit, watch, props.status)}
      <Box flexDirection="column">
        {changes.length > 1 && (
          <Box flexDirection="column">
            <Button key="change:all" plain onPress={() => pick(null)}>{`${detail.change === null ? '▶' : '　'} 全部 ${changes.length} 次改動`}</Button>
            {changes.map((change, n) => (
              <Button key={`change:${n}`} plain onPress={() => pick(n)}>{`${detail.change === n ? '▶' : '　'} ${clock(change.at)}　${sizeText(change.withheld, change)}`}</Button>
            ))}
          </Box>
        )}
        {parts.length > 1 && <Text color="warning">中間有別的來源改過這個檔案，所以分成 {parts.length} 段，別人的改動不在裡面</Text>}
        <Text dimColor>{sheet.part.title}</Text>
        {sheet.source === undefined ? <Text>{visible(sheet.part.note ?? '')}</Text> : <Code format="diff" path={file.path} source={sheet.source} />}
        {sheets.length > 1 && (
          <Box gap={1}>
            <Text>第 {page + 1} 頁，共 {sheets.length} 頁</Text>
            {page > 0 && <Button key="previous" onPress={() => pick(detail.change, page - 1)}>上一頁</Button>}
            {page < sheets.length - 1 && <Button key="next" onPress={() => pick(detail.change, page + 1)}>下一頁</Button>}
          </Box>
        )}
      </Box>
      {agent ? (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <Text bold>任務</Text>
            {Prompt(kit, agent.prompts.findLast(prompt => prompt.at <= picked.at)?.text, open, acts)}
          </Box>
          <Box flexDirection="column">
            <Text bold>改之前做了什麼</Text>
            {earlier.length > LINES_BEFORE && <Button key="agent" onPress={() => acts.show({ kind: 'agent', agent: agent.id })}>{`更早還有 ${earlier.length - LINES_BEFORE} 項，看完整紀錄`}</Button>}
            {Activity(kit, earlier.slice(-LINES_BEFORE), open, acts)}
          </Box>
          <Box flexDirection="column">
            <Text bold>改之前說了什麼（自述）</Text>
            {props.said ? <Text>{visible(props.said)}</Text> : <Text dimColor>{props.said === '' ? '改之前沒有說明' : '找不到當時的說明'}</Text>}
          </Box>
        </Box>
      ) : (
        <Box flexDirection="column">
          <Text bold>為什麼來源不明</Text>
          <Text>{doubtText(picked, watch)}</Text>
        </Box>
      )}
    </Box>
  )
}
