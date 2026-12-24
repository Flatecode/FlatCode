import * as monaco from 'monaco-editor/editor/editor.api.js'
import 'monaco-editor/languages/definitions/register.all.js'
import 'monaco-editor/features/find/register.js'
import 'monaco-editor/features/folding/register.js'
import 'monaco-editor/features/codicon/register.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import { useEffect, useRef } from 'react'
import { languageOf } from '../lib/format'

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

/** Monaco only takes six-digit colors, and the CSS build shortens #ffffff to #fff. */
function cssVar(name: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return /^#[0-9a-f]{3}$/i.test(value) ? value.replace(/[0-9a-f]/gi, '$&$&') : value
}

/** Builds the Monaco theme from the app's own color variables, so both always match. */
export function applyMonacoTheme(dark: boolean): void {
  const rule = (token: string, name: string): monaco.editor.ITokenThemeRule => ({ token, foreground: cssVar(name).slice(1) })
  monaco.editor.defineTheme('flatcode', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      rule('comment', '--syn-com'),
      rule('keyword', '--syn-key'),
      rule('string', '--syn-str'),
      rule('number', '--syn-num'),
      rule('type', '--syn-type'),
      rule('tag', '--syn-fn'),
      rule('attribute.name', '--syn-num'),
      rule('attribute.value', '--syn-str'),
      rule('delimiter', '--ink-2'),
      rule('identifier', '--ink')
    ],
    colors: {
      'editor.background': cssVar('--surface'),
      'editor.foreground': cssVar('--ink'),
      'editorLineNumber.foreground': cssVar('--ink-3'),
      'editorLineNumber.activeForeground': cssVar('--ink-2'),
      'editor.lineHighlightBorder': '#00000000',
      'editorGutter.background': cssVar('--surface'),
      'editorWidget.background': cssVar('--raised'),
      'editorWidget.border': cssVar('--line-strong'),
      'diffEditor.insertedLineBackground': dark ? '#56c98f1f' : '#1772451a',
      'diffEditor.insertedTextBackground': dark ? '#56c98f1f' : '#17724517',
      'diffEditor.removedLineBackground': dark ? '#f47d781f' : '#c0332e17',
      'diffEditor.removedTextBackground': dark ? '#f47d7826' : '#c0332e1c',
      'diffEditor.border': cssVar('--line'),
      'diffEditor.unchangedRegionBackground': cssVar('--raised'),
      'scrollbarSlider.background': cssVar('--line-strong'),
      focusBorder: '#00000000'
    }
  })
  monaco.editor.setTheme('flatcode')
}

const OPTIONS: monaco.editor.IEditorOptions = {
  readOnly: true,
  domReadOnly: true,
  automaticLayout: true,
  fontFamily: "'Geist Mono Variable', 'Cascadia Mono', Consolas, monospace",
  fontSize: 12.5,
  lineHeight: 19,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderLineHighlight: 'none',
  overviewRulerLanes: 0,
  lineNumbersMinChars: 3,
  padding: { top: 8, bottom: 8 },
  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, alwaysConsumeMouseWheel: false },
  contextmenu: false,
  occurrencesHighlight: 'off',
  selectionHighlight: false
}

export function CodeView({ path, text, dark }: { path: string; text: string; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null)
  useEffect(() => applyMonacoTheme(dark), [dark])
  useEffect(() => {
    if (!host.current) return
    const created = monaco.editor.create(host.current, { ...OPTIONS, model: null })
    editor.current = created
    return () => {
      created.getModel()?.dispose()
      created.dispose()
      editor.current = null
    }
  }, [])
  useEffect(() => {
    const view = editor.current
    if (!view) return
    const old = view.getModel()
    const model = monaco.editor.createModel(text, languageOf(path))
    const position = old ? view.getScrollTop() : 0
    view.setModel(model)
    view.setScrollTop(position)
    old?.dispose()
  }, [path, text])
  return <div ref={host} className="selectable h-full" />
}

interface DiffProps {
  path: string
  before: string
  after: string
  sideBySide: boolean
  dark: boolean
}
export function DiffEditorView({ path, before, after, sideBySide, dark }: DiffProps) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<monaco.editor.IStandaloneDiffEditor>(null)
  useEffect(() => applyMonacoTheme(dark), [dark])
  useEffect(() => {
    if (!host.current) return
    const created = monaco.editor.createDiffEditor(host.current, {
      ...OPTIONS,
      originalEditable: false,
      renderOverviewRuler: false,
      renderIndicators: false,
      renderMarginRevertIcon: false,
      useInlineViewWhenSpaceIsLimited: false,
      hideUnchangedRegions: { enabled: true, contextLineCount: 3, minimumLineCount: 4 }
    })
    editor.current = created
    return () => {
      const model = created.getModel()
      created.dispose()
      model?.original.dispose()
      model?.modified.dispose()
      editor.current = null
    }
  }, [])
  useEffect(() => editor.current?.updateOptions({ renderSideBySide: sideBySide }), [sideBySide])
  useEffect(() => {
    const view = editor.current
    if (!view) return
    const old = view.getModel()
    const language = languageOf(path)
    view.setModel({ original: monaco.editor.createModel(before, language), modified: monaco.editor.createModel(after, language) })
    old?.original.dispose()
    old?.modified.dispose()
  }, [path, before, after])
  return <div ref={host} className="selectable h-full" />
}
