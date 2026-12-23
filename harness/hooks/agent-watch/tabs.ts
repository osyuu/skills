import type { Tab, View } from '../../types'
import type { FileView, Watch } from './model'

const TABS_KEPT = 8

export const LIST_ONLY: View = { tabs: [], shown: null }

export const tabId = (tab: Tab) => (tab.kind === 'test' ? `test:${tab.task}` : `file:${tab.task ?? ''}:${tab.path}`)

export const taskOf = (watch: Watch, tab: Tab) => watch.tasks.find(task => task.id === tab.task)

export const fileOf = (watch: Watch, tab: Tab): FileView | undefined =>
  tab.kind === 'file' ? (tab.task === null ? watch.unknown : (taskOf(watch, tab)?.files ?? [])).find(file => file.path === tab.path) : undefined

/** Without the tabs whose record is gone: a change may turn out to be another's. */
export const standing = (view: View, watch: Watch): View => {
  const tabs = view.tabs.filter(tab => (tab.kind === 'file' ? fileOf(watch, tab) : taskOf(watch, tab)?.failedTest) !== undefined)
  return { tabs, shown: tabs.some(tab => tabId(tab) === view.shown) ? view.shown : null }
}

/** One tab per thing: what is open already is only shown. */
export const opened = (view: View, tab: Tab): View => {
  const id = tabId(tab)
  return { tabs: view.tabs.some(one => tabId(one) === id) ? view.tabs : [...view.tabs, tab].slice(-TABS_KEPT), shown: id }
}

/** What stands left of a closed tab is shown next, at last the list. */
export const closed = ({ tabs, shown }: View, id: string): View => {
  const at = tabs.findIndex(tab => tabId(tab) === id)
  const left = tabs[at - 1]
  return { tabs: tabs.filter(tab => tabId(tab) !== id), shown: shown !== id ? shown : left ? tabId(left) : null }
}

/** Leafing through files uses one tab, or each would leave one behind. */
export const stepped = (view: View, tab: Tab): View => {
  const id = tabId(tab)
  return view.tabs.some(one => tabId(one) === id) ? { ...view, shown: id } : { tabs: view.tabs.map(one => (tabId(one) === view.shown ? tab : one)), shown: id }
}

/** The files beside this one, in the order of the list. */
export const neighbours = (watch: Watch, id: string): { at: number; total: number; previous?: Tab; next?: Tab } => {
  const groups: [string | null, FileView[]][] = [...watch.tasks.map((task): [string, FileView[]] => [task.id, task.files]), [null, watch.unknown]]
  const all = groups.flatMap(([task, files]) => files.filter(file => file.place === 'project').map((file): Tab => ({ kind: 'file', task, path: file.path, page: 0 })))
  const at = all.findIndex(tab => tabId(tab) === id)
  const [previous, next] = at < 0 ? [] : [all[at - 1], all[at + 1]]
  return { at, total: all.length, ...(previous && { previous }), ...(next && { next }) }
}
