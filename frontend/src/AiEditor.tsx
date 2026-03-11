import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  createGeneration,
  getGenerationVersions,
  listAuditEvents,
  listGenerations,
  rollbackGeneration,
  type AuditEventListItem,
  type GenerationListItem,
  type GenerationVersionsResponse,
} from './api'

type Framework =
  | 'HTML/CSS'
  | 'React'

type CenterTab = 'preview' | 'code' | 'terminal'

type RightTab = 'console' | 'logs' | 'component'

type FileNode =
  | { id: string; type: 'file'; name: string }
  | { id: string; type: 'folder'; name: string; open: boolean; children: FileNode[] }

type ChatMsg = {
  role: 'ai' | 'user'
  text: string
  edits?: { file: string; added: number; removed: number }[]
}

type CodeFile = { path: string; content: string }

const FRAMEWORKS: Framework[] = ['HTML/CSS', 'React']

type GenerationApiResponse = {
  generationId?: string
  codeBundle?: { files?: CodeFile[] }
  uiSpec?: unknown
  aiReport?: unknown
}

function fileTreeFromPaths(files: CodeFile[]): { tree: FileNode[]; byId: Map<string, CodeFile> } {
  const root: { children: Map<string, any> } = { children: new Map() }
  const byId = new Map<string, CodeFile>()

  const ensureFolder = (parent: any, folderName: string) => {
    if (!parent.children.has(folderName)) {
      parent.children.set(folderName, { type: 'folder', name: folderName, children: new Map() })
    }
    return parent.children.get(folderName)
  }

  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean)
    let cur = root
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      const isLast = i === parts.length - 1
      if (isLast) {
        const id = f.path
        cur.children.set(part, { type: 'file', name: part, id })
        byId.set(id, f)
      } else {
        cur = ensureFolder(cur, part)
      }
    }
  }

  const toNodes = (folder: any, prefix: string): FileNode[] => {
    const entries = Array.from(folder.children.entries()) as [string, any][]
    entries.sort((a, b) => a[0].localeCompare(b[0]))

    const folders: FileNode[] = []
    const leafFiles: FileNode[] = []

    for (const [name, node] of entries) {
      if (node.type === 'folder') {
        const id = prefix ? `${prefix}/${name}` : name
        folders.push({
          id,
          type: 'folder',
          name,
          open: true,
          children: toNodes(node, id),
        })
      } else {
        leafFiles.push({ id: node.id, type: 'file', name: node.name })
      }
    }

    return [...folders, ...leafFiles]
  }

  return { tree: toNodes(root, ''), byId }
}

function countFiles(nodes: FileNode[]): number {
  let total = 0
  for (const n of nodes) {
    if (n.type === 'file') total += 1
    else total += countFiles(n.children)
  }
  return total
}

function flattenFiles(nodes: FileNode[]): FileNode[] {
  const out: FileNode[] = []
  for (const n of nodes) {
    if (n.type === 'file') out.push(n)
    else out.push(...flattenFiles(n.children))
  }
  return out
}

function findNode(nodes: FileNode[], id: string): FileNode | null {
  for (const n of nodes) {
    if (n.id === id) return n
    if (n.type === 'folder') {
      const hit = findNode(n.children, id)
      if (hit) return hit
    }
  }
  return null
}

export function AiEditor({ accessToken }: { accessToken?: string }) {
  // Onboarding
  const [currentStep, setCurrentStep] = useState<0 | 1 | 2 | 3>(0)
  const [selectedFw, setSelectedFw] = useState<Framework | null>(null)
  const [projectName, setProjectName] = useState('my-awesome-app')
  const [buildingWhat, setBuildingWhat] = useState('A portfolio with contact form…')
  const [authNeed, setAuthNeed] = useState('Yes / No / OAuth')
  const [stylingApproach, setStylingApproach] = useState('Tailwind / CSS Modules / etc.')
  const [customPrompt, setCustomPrompt] = useState('')
  const [sentPrompt, setSentPrompt] = useState('')

  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [droppedFiles, setDroppedFiles] = useState<File[]>([])

  // IDE
  const [ideVisible, setIdeVisible] = useState(false)
  const [centerTab, setCenterTab] = useState<CenterTab>('preview')
  const [rightTab, setRightTab] = useState<RightTab>('console')
  const [isMobile, setIsMobile] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedEl, setSelectedEl] = useState<string | null>(null)

  const [chatInput, setChatInput] = useState('')
  const [diffVisible, setDiffVisible] = useState(false)
  const [diffEdits, setDiffEdits] = useState<{ file: string; added: number; removed: number }[]>([])
  const [isFullscreen, setIsFullscreen] = useState(false)

  const [buildMsg, setBuildMsg] = useState('Scaffolding project…')
  const [buildPct, setBuildPct] = useState(0)
  const [isBuilding, setIsBuilding] = useState(false)
  const [buildError, setBuildError] = useState<string | null>(null)

  const [apiResult, setApiResult] = useState<GenerationApiResponse | null>(null)
  const [history, setHistory] = useState<GenerationListItem[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)

  const [selectedGenerationId, setSelectedGenerationId] = useState<string | null>(null)
  const [auditEvents, setAuditEvents] = useState<AuditEventListItem[]>([])
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditError, setAuditError] = useState<string | null>(null)

  const [versions, setVersions] = useState<GenerationVersionsResponse | null>(null)
  const [versionsLoading, setVersionsLoading] = useState(false)
  const [versionsError, setVersionsError] = useState<string | null>(null)

  const loadHistory = useCallback(async () => {
    try {
      setHistoryError(null)
      setHistoryLoading(true)
      const items = await listGenerations(accessToken)
      setHistory(items)
    } catch (e: any) {
      setHistoryError(e?.message ?? 'Unable to load history')
    } finally {
      setHistoryLoading(false)
    }
  }, [accessToken])

  const loadAudit = useCallback(
    async (generationId: string) => {
      try {
        setAuditError(null)
        setAuditLoading(true)
        const items = await listAuditEvents(generationId, accessToken)
        setAuditEvents(items)
      } catch (e: any) {
        setAuditError(e?.message ?? 'Unable to load audit')
        setAuditEvents([])
      } finally {
        setAuditLoading(false)
      }
    },
    [accessToken],
  )

  const loadVersions = useCallback(
    async (generationId: string) => {
      try {
        setVersionsError(null)
        setVersionsLoading(true)
        const v = await getGenerationVersions(generationId, accessToken)
        setVersions(v)
      } catch (e: any) {
        setVersionsError(e?.message ?? 'Unable to load versions')
        setVersions(null)
      } finally {
        setVersionsLoading(false)
      }
    },
    [accessToken],
  )

  const doRollback = useCallback(
    async (generationId: string, version: number) => {
      try {
        setVersionsError(null)
        await rollbackGeneration(generationId, version, accessToken)
        await Promise.all([loadHistory(), loadAudit(generationId), loadVersions(generationId)])
      } catch (e: any) {
        setVersionsError(e?.message ?? 'Rollback failed')
      }
    },
    [accessToken, loadAudit, loadHistory, loadVersions],
  )

  useEffect(() => {
    if (ideVisible && rightTab === 'logs') {
      void loadHistory()
    }
  }, [ideVisible, rightTab, loadHistory])

  const defaultTree = useMemo<FileNode[]>(
    () => [
      {
        id: 'src',
        type: 'folder',
        name: 'src',
        open: true,
        children: [
          { id: 'src/App.jsx', type: 'file', name: 'App.jsx' },
          { id: 'src/main.jsx', type: 'file', name: 'main.jsx' },
          { id: 'src/index.css', type: 'file', name: 'index.css' },
          {
            id: 'src/components',
            type: 'folder',
            name: 'components',
            open: true,
            children: [
              { id: 'src/components/Hero.jsx', type: 'file', name: 'Hero.jsx' },
              { id: 'src/components/Navbar.jsx', type: 'file', name: 'Navbar.jsx' },
            ],
          },
        ],
      },
      {
        id: 'public',
        type: 'folder',
        name: 'public',
        open: false,
        children: [{ id: 'public/logo.svg', type: 'file', name: 'logo.svg' }],
      },
      { id: 'package.json', type: 'file', name: 'package.json' },
      { id: 'vite.config.js', type: 'file', name: 'vite.config.js' },
    ],
    [],
  )

  const [tree, setTree] = useState<FileNode[]>(defaultTree)
  const [activeFileId, setActiveFileId] = useState<string>('src/components/Hero.jsx')

  const codeFiles = useMemo(() => {
    const files = apiResult?.codeBundle?.files
    if (!files || files.length === 0) return null
    return fileTreeFromPaths(files)
  }, [apiResult])

  // Keep a single stateful tree so folder toggles work for both mock and API-driven files.
  const effectiveTree = tree

  const effectiveFileContents = useMemo(() => {
    if (codeFiles) return codeFiles.byId
    const map = new Map<string, CodeFile>()
    map.set('src/App.jsx', {
      path: 'src/App.jsx',
      content:
        "import { useState } from 'react'\nimport Navbar from './components/Navbar'\nimport Hero from './components/Hero'\nimport './index.css'\n\nfunction App() {\n  const [count, setCount] = useState(0)\n\n  return (\n    <div className=\"app\">\n      <Navbar />\n      <Hero\n        count={count}\n        onCount={() => setCount(c => c + 1)}\n      />\n    </div>\n  )\n}\n\nexport default App",
    })
    map.set('src/main.jsx', {
      path: 'src/main.jsx',
      content:
        "import React from 'react'\nimport ReactDOM from 'react-dom/client'\nimport App from './App'\n\nReactDOM.createRoot(\n  document.getElementById('root')\n).render(\n  <React.StrictMode>\n    <App />\n  </React.StrictMode>\n)",
    })
    map.set('src/index.css', {
      path: 'src/index.css',
      content:
        ":root {\n  --primary: #6ee7b7;\n  --bg: #0f172a;\n  --surface: #1e293b;\n}\n\nbody {\n  background: var(--bg);\n  color: #f1f5f9;\n  font-family: sans-serif;\n}\n\n.navbar {\n  display: flex;\n  justify-content: space-between;\n  padding: 1rem 2rem;\n  background: var(--surface);\n}\n\n.hero {\n  text-align: center;\n  padding: 5rem 2rem;\n}\n\n.btn-primary {\n  background: var(--primary);\n  color: #000;\n  padding: .6rem 1.4rem;\n  border: none;\n  border-radius: 6px;\n  cursor: pointer;\n}",
    })
    map.set('src/components/Hero.jsx', {
      path: 'src/components/Hero.jsx',
      content:
        'export default function Hero({ count, onCount }) {\n  return (\n    <section className="hero">\n      <h1>Welcome to My App</h1>\n      <p>Built with React + Vite</p>\n      <button\n        onClick={onCount}\n        className="btn-primary"\n      >\n        Count: {count}\n      </button>\n    </section>\n  )\n}',
    })
    map.set('src/components/Navbar.jsx', {
      path: 'src/components/Navbar.jsx',
      content:
        'export default function Navbar() {\n  return (\n    <nav className="navbar">\n      <span className="logo">MyApp</span>\n      <ul>\n        <li><a href="#">Home</a></li>\n        <li><a href="#">About</a></li>\n        <li><a href="#">Contact</a></li>\n      </ul>\n    </nav>\n  )\n}',
    })
    map.set('public/logo.svg', {
      path: 'public/logo.svg',
      content:
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">\n  <circle cx="50" cy="50" r="40" fill="#6ee7b7"/>\n  <text x="50" y="58" text-anchor="middle"\n    font-size="28" fill="#000">M</text>\n</svg>',
    })
    map.set('package.json', {
      path: 'package.json',
      content:
        '{\n  "name": "my-app",\n  "version": "1.0.0",\n  "scripts": {\n    "dev": "vite",\n    "build": "vite build"\n  },\n  "dependencies": {\n    "react": "^18.2.0",\n    "react-dom": "^18.2.0"\n  },\n  "devDependencies": {\n    "vite": "^5.0.0"\n  }\n}',
    })
    map.set('vite.config.js', {
      path: 'vite.config.js',
      content:
        "import { defineConfig } from 'vite'\nimport react from '@vitejs/plugin-react'\n\nexport default defineConfig({\n  plugins: [react()],\n  server: { port: 3000 }\n})",
    })
    return map
  }, [codeFiles])

  useEffect(() => {
    // When an API result arrives, swap the explorer to the generated file tree and select a sensible default.
    if (codeFiles) {
      setTree(codeFiles.tree)

      const prefer = ['index.html', 'styles.css', 'src/App.tsx', 'src/App.jsx']
      const allKeys = Array.from(codeFiles.byId.keys())
      // Prefer first HTML file for preview
      const firstHtml = allKeys.find((k) => k.endsWith('.html'))
      const next = firstHtml ?? prefer.find((id) => codeFiles.byId.has(id)) ?? allKeys[0]
      if (next && !codeFiles.byId.has(activeFileId)) {
        setActiveFileId(next)
        setCenterTab('code')
      }
      return
    }

    // No API result yet (or cleared): show the built-in demo tree.
    setTree(defaultTree)
  }, [codeFiles, defaultTree, activeFileId])

  const previewSrcDoc = useMemo(() => {
    // Multi-file support: preview the active HTML file (or index.html), inlining all CSS.
    const activeContent = effectiveFileContents.get(activeFileId)
    const activeIsHtml = activeFileId.endsWith('.html') && activeContent
    const htmlFile = activeIsHtml
      ? activeContent
      : effectiveFileContents.get('index.html')

    const html = htmlFile?.content
    if (!html) return null

    // Collect all CSS files and inline them
    const cssBlocks: string[] = []
    for (const [path, file] of effectiveFileContents.entries()) {
      if (path.endsWith('.css') && file.content) {
        cssBlocks.push(file.content)
      }
    }
    // Collect all JS files and inline them
    const jsBlocks: string[] = []
    for (const [path, file] of effectiveFileContents.entries()) {
      if (path.endsWith('.js') && file.content) {
        jsBlocks.push(file.content)
      }
    }

    let result = html
    if (cssBlocks.length > 0) {
      const styleTag = `\n<style>\n${cssBlocks.join('\n')}\n</style>\n`
      if (result.includes('</head>')) {
        result = result.replace('</head>', styleTag + '</head>')
      } else {
        result = styleTag + result
      }
    }
    if (jsBlocks.length > 0) {
      const scriptTag = `\n<script>\n${jsBlocks.join('\n')}\n</script>\n`
      if (result.includes('</body>')) {
        result = result.replace('</body>', scriptTag + '</body>')
      } else {
        result = result + scriptTag
      }
    }
    // Inject a navigation interceptor so clicking links to other .html files
    // posts a message to the parent to switch pages instead of navigating away.
    const navScript = `<script>
document.addEventListener('click', function(e) {
  var a = e.target.closest('a[href]');
  if (!a) return;
  var href = a.getAttribute('href');
  if (href && href.endsWith('.html') && !href.startsWith('http')) {
    e.preventDefault();
    window.parent.postMessage({ type: 'navigate', path: href }, '*');
  }
});
</script>`
    if (result.includes('</body>')) {
      result = result.replace('</body>', navScript + '</body>')
    } else {
      result = result + navScript
    }
    return result
  }, [effectiveFileContents, activeFileId])

  // Listen for navigation messages from the preview iframe
  useEffect(() => {
    const handleMessage = (e: MessageEvent) => {
      if (e.data?.type === 'navigate' && typeof e.data.path === 'string') {
        const target = e.data.path.replace(/^\.\//, '')
        if (effectiveFileContents.has(target)) {
          setActiveFileId(target)
          setCenterTab('preview')
        }
      }
    }
    window.addEventListener('message', handleMessage)
    return () => window.removeEventListener('message', handleMessage)
  }, [effectiveFileContents])

  const previewKey = useMemo(() => {
    if (!previewSrcDoc) return 'no-preview'
    const gen = apiResult?.generationId ?? 'no-gen'
    return `${gen}:${previewSrcDoc.length}`
  }, [apiResult?.generationId, previewSrcDoc])

  const returnedFilePaths = useMemo(() => {
    const files = apiResult?.codeBundle?.files
    if (!files || files.length === 0) return []
    return files.map((f) => f.path)
  }, [apiResult])

  const logs = useMemo(
    () => [
      { type: 'info', msg: 'Server running on http://localhost:3000', t: '09:12:01' },
      { type: 'warn', msg: 'React DevTools not detected', t: '09:12:02' },
      { type: 'info', msg: 'HMR ready', t: '09:12:02' },
      { type: 'success', msg: '✓ Build complete (1.2s)', t: '09:12:04' },
      { type: 'error', msg: 'Warning: Missing key prop in list', t: '09:12:06' },
    ],
    [],
  )

  const [chatMessages, setChatMessages] = useState<ChatMsg[]>([
    {
      role: 'ai',
      text: 'Project created! Scaffolded a React + Vite app with Navbar and Hero. Running on localhost:3000.',
    },
    { role: 'user', text: 'Make the hero background a dark gradient' },
    {
      role: 'ai',
      text: 'Done! Updated Hero.jsx and index.css with a gradient background.',
      edits: [
        { file: 'Hero.jsx', added: 2, removed: 1 },
        { file: 'index.css', added: 4, removed: 2 },
      ],
    },
  ])

  const fileCount = useMemo(() => countFiles(effectiveTree), [effectiveTree])
  const activeFileName = useMemo(() => {
    const node = findNode(effectiveTree, activeFileId)
    return node?.type === 'file' ? node.name : activeFileId
  }, [effectiveTree, activeFileId])

  const activeCode = useMemo(() => {
    return effectiveFileContents.get(activeFileId)?.content ?? '// Select a file from the explorer'
  }, [effectiveFileContents, activeFileId])

  const openFile = useCallback(
    (id: string) => {
      setActiveFileId(id)
      setCenterTab('code')
    },
    [setActiveFileId],
  )

  const toggleFolder = useCallback(
    (id: string) => {
      const clone = structuredClone(effectiveTree)
      const node = findNode(clone, id)
      if (node && node.type === 'folder') {
        node.open = !node.open
        setTree(clone)
      }
    },
    [effectiveTree],
  )

  const renderTreeNodes = (nodes: FileNode[], depth: number) => {
    return nodes.map((node) => {
      const isActive = node.id === activeFileId
      const padLeft = 8 + depth * 14
      const rowStyle: React.CSSProperties = {
        padding: `4px 6px 4px ${padLeft}px`,
        color: isActive ? '#6ee7b7' : 'rgba(255,255,255,.6)',
        background: isActive ? 'rgba(110,231,183,.1)' : 'transparent',
        transition: 'background .1s',
        fontSize: 12,
        fontFamily: "'JetBrains Mono',monospace",
      }

      return (
        <React.Fragment key={node.id}>
          <div
            className="file-row flex items-center gap-1 rounded-md cursor-pointer select-none"
            style={rowStyle}
            onClick={() => {
              if (node.type === 'file') openFile(node.id)
              else toggleFolder(node.id)
            }}
          >
            <span style={{ fontSize: 10, opacity: 0.5, minWidth: 10 }}>
              {node.type === 'folder' ? (node.open ? '▾' : '▸') : ''}
            </span>
            <span style={{ opacity: 0.7 }}>{node.type === 'file' ? '📄' : node.open ? '📂' : '📁'}</span>
            <span className="flex-1">{node.name}</span>
            <button
              className="del-btn text-xs px-1 rounded cursor-pointer"
              style={{ opacity: 0, background: 'none', border: 'none', color: 'rgba(248,113,113,.7)', lineHeight: 1 }}
              onClick={(e) => {
                e.stopPropagation()
                // demo: no delete in MVP to keep things stable
              }}
              aria-label="Delete"
            >
              ×
            </button>
          </div>
          {node.type === 'folder' && node.open ? renderTreeNodes(node.children, depth + 1) : null}
        </React.Fragment>
      )
    })
  }

  const pillTitles = ['Upload', 'Framework', 'Questions', 'Building']

  const onDropFiles = (files: File[]) => {
    setDroppedFiles((prev) => {
      const map = new Map(prev.map((f) => [f.name + ':' + f.size, f]))
      for (const f of files) map.set(f.name + ':' + f.size, f)
      return Array.from(map.values())
    })
  }

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    onDropFiles(Array.from(e.dataTransfer.files || []))
  }

  const startBuild = async () => {
    setIsBuilding(true)
    setBuildError(null)
    setBuildPct(0)
    setBuildMsg('Extracting documents…')

    // Time-based progress estimation.  Never reaches 100% until the API responds.
    // Tuned for two-model pipeline: ~30s planning + ~2-5min per-file code generation.
    const startTime = Date.now()
    let stopped = false
    const tick = () => {
      if (stopped) return
      const elapsedS = (Date.now() - startTime) / 1000
      // Slower asymptotic curve for longer pipeline (~5-10 min total)
      const pct = Math.min(95, 95 * (1 - Math.exp(-elapsedS / 300)))
      setBuildPct(pct)

      if (elapsedS < 15) setBuildMsg('Extracting documents…')
      else if (elapsedS < 45) setBuildMsg('AI planner (3B) is analyzing requirements…')
      else if (elapsedS < 90) setBuildMsg('Planner creating file list…')
      else if (elapsedS < 150) setBuildMsg('AI coder (7B) generating HTML pages…')
      else if (elapsedS < 250) setBuildMsg('Coder generating stylesheets…')
      else if (elapsedS < 400) setBuildMsg('Generating remaining files…')
      else if (elapsedS < 600) setBuildMsg('Still working — large projects take a few minutes…')
      else setBuildMsg('Almost done…')
    }

    const interval = window.setInterval(tick, 800)

    try {
      const autoPrompt = `Project name: ${projectName}\nFramework: ${selectedFw ?? 'HTML/CSS'}\nGoal: ${buildingWhat}\nAuth: ${authNeed}\nStyling: ${stylingApproach}`
      const prompt = customPrompt.trim() || autoPrompt
      setSentPrompt(prompt)
      const result = (await createGeneration(prompt, droppedFiles, accessToken)) as GenerationApiResponse
      setApiResult(result)
      void loadHistory()

      stopped = true
      window.clearInterval(interval)
      setBuildPct(100)
      setBuildMsg('Build complete.')
      setTimeout(() => {
        setIsBuilding(false)
      }, 450)
    } catch (e: any) {
      stopped = true
      window.clearInterval(interval)
      setIsBuilding(false)
      setBuildError(e?.message ?? 'Build failed')
    }
  }

  const goStep = async (n: 0 | 1 | 2 | 3) => {
    setCurrentStep(n)
    if (n === 3) {
      await startBuild()
    }
  }

  const sendChat = () => {
    const val = chatInput.trim()
    if (!val) return

    const userText = val + (selectedEl ? ` [element: ${selectedEl}]` : '')
    setChatMessages((prev) => [...prev, { role: 'user', text: userText }])

    setChatInput('')

    const aiText = `Got it! I'll ${val.toLowerCase().includes('color') || val.toLowerCase().includes('colour') ? 'update the styles for' : 'modify'} ${selectedEl || 'the component'}.`

    window.setTimeout(() => {
      const edit = { file: activeFileName, added: 3, removed: 1 }
      setChatMessages((prev) => [...prev, { role: 'ai', text: aiText, edits: [edit] }])
      setDiffEdits([edit])
      setDiffVisible(true)
    }, 600)

    setSelectedEl(null)
    setSelectMode(false)
  }

  const logColor: Record<string, string> = {
    error: '#f87171',
    warn: '#fbbf24',
    success: '#34d399',
    info: 'rgba(255,255,255,.45)',
  }

  if (!ideVisible) {
    return (
      <div id="onboarding" className="min-h-screen flex flex-col items-center justify-center p-6 sm:p-12 overflow-x-hidden relative">
        <div className="w-full max-w-5xl space-y-12 relative z-10">
          <header className="text-center space-y-6">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full glass border-emerald-500/20 text-[10px] uppercase tracking-[0.2em] font-black text-emerald-400 mb-2">
              <span className="w-1 h-1 rounded-full bg-emerald-400 animate-pulse" />
              Smarter Code Generation
            </div>
            <h1 className="text-6xl sm:text-7xl font-black tracking-tightest leading-tight">
              Build your next <span className="glow-text-subtle" style={{ color: 'var(--accent)' }}>Masterpiece</span>.
            </h1>
            <p className="text-lg text-slate-400 font-medium max-w-2xl mx-auto leading-relaxed">
              Orchestrate a swarm of AI agents to architect, design, and code your entire web application at the speed of thought.
            </p>
          </header>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            <div className="lg:col-span-2 space-y-8">
              <div className="glass p-8 rounded-3xl border-white/5 space-y-8">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                  <div className="space-y-2">
                    <label className="text-[10px] uppercase tracking-widest font-black text-slate-500 ml-1">Project Name</label>
                    <input
                      className="input-field w-full h-14 text-lg"
                      placeholder="super-studio-v1"
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                    />
                  </div>
                  <div className="space-y-2">
                    <label className="text-[10px] uppercase tracking-widest font-black text-slate-500 ml-1">Stack Architecture</label>
                    <div className="flex gap-2">
                      {[
                        { id: 'React', icon: '⚛️', label: 'React' },
                        { id: 'HTML/CSS', icon: '🎨', label: 'Vanilla' }
                      ].map(fw => (
                        <button
                          key={fw.id}
                          onClick={() => setSelectedFw(fw.id as any)}
                          className={`flex-1 h-14 flex items-center justify-center gap-3 rounded-2xl border font-bold transition-all ${selectedFw === fw.id ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400' : 'border-white/5 bg-white/2 text-slate-500 hover:bg-white/5'}`}
                        >
                          <span>{fw.icon}</span>
                          <span className="text-sm">{fw.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex justify-between items-end mb-1">
                    <label className="text-[10px] uppercase tracking-widest font-black text-slate-500 ml-1">Visual Intent & Requirements</label>
                    <button
                      className="text-[10px] font-bold text-emerald-500/60 hover:text-emerald-400 underline underline-offset-4 decoration-emerald-500/20"
                      onClick={() => setCustomPrompt('Create a premium fintech dashboard with glassmorphism, dark mode, complex data visualizations using SVG/CSS, and a multi-step onboarding flow. Use a sophisticated deep space color palette with cyan accents.')}
                    >
                      Use FinTech Template
                    </button>
                  </div>
                  <textarea
                    className="input-field w-full h-[240px] resize-none py-6 px-6 text-base leading-relaxed"
                    placeholder="E.g. Build me a high-end furniture e-commerce store with a minimalist grid, smooth hover transitions, and a responsive product detail page..."
                    value={customPrompt}
                    onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setCustomPrompt(e.target.value)}
                  />
                </div>

                <div className="pt-4">
                  <button
                    onClick={startBuild}
                    disabled={isBuilding || !projectName || !customPrompt}
                    className={`
                      w-full relative px-12 py-5 rounded-2xl font-black text-lg tracking-widest uppercase transition-all duration-500
                      ${isBuilding || !projectName || !customPrompt
                        ? 'bg-slate-800 text-slate-600 cursor-not-allowed opacity-50'
                        : 'bg-emerald-500 text-slate-950 hover:bg-emerald-400 active:scale-[0.98] shadow-[0_0_50px_rgba(16,185,129,0.3)]'}
                    `}
                  >
                    {isBuilding ? (
                      <div className="flex items-center justify-center gap-4">
                        <div className="w-5 h-5 border-2 border-slate-900/30 border-t-slate-900 rounded-full animate-spin" />
                        <span>Initializing Swarm...</span>
                      </div>
                    ) : (
                      'Execute Dream Vision'
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-8">
              <div className="glass p-8 rounded-3xl border-white/5 space-y-6">
                <h3 className="text-sm uppercase tracking-[0.2em] font-black text-slate-400">Agent Status</h3>
                <div className="space-y-6">
                  {[
                    { agent: 'Planner', desc: 'Strategy Orchestration', status: buildPct >= 5 ? 'ACTIVE' : 'IDLE' },
                    { agent: 'Architect', desc: 'System Design', status: buildPct >= 20 ? 'ACTIVE' : 'IDLE' },
                    { agent: 'Engineer', desc: 'Production Codebase', status: buildPct >= 50 ? 'ACTIVE' : 'IDLE' }
                  ].map((a, i) => (
                    <div key={a.agent} className="flex gap-4 group">
                      <div className={`w-10 h-10 rounded-xl glass border-white/5 flex items-center justify-center font-bold transition-all ${a.status === 'ACTIVE' ? 'text-emerald-400 border-emerald-500/20 bg-emerald-500/10' : 'text-slate-600'}`}>
                        {i + 1}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-black text-slate-200">{a.agent}</span>
                          <span className={`text-[8px] font-black px-1.5 py-0.5 rounded border ${a.status === 'ACTIVE' ? 'border-emerald-500/30 text-emerald-500 bg-emerald-500/5' : 'border-white/5 text-slate-600'}`}>
                            {a.status}
                          </span>
                        </div>
                        <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest mt-0.5">{a.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>

                {isBuilding && (
                  <div className="pt-4 space-y-4">
                    <div className="h-1 bg-white/5 rounded-full overflow-hidden">
                      <div className="h-full bg-emerald-500 rounded-full progress-bar shadow-[0_0_10px_#10b981]" style={{ width: `${buildPct}%` }} />
                    </div>
                    <div className="flex justify-between items-center text-[10px] font-black tracking-widest opacity-40 italic">
                      <span>{buildMsg}</span>
                      <span>{Math.floor(buildPct)}%</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="glass p-8 rounded-3xl border-white/5">
                <div className="flex items-center gap-3 mb-6">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 text-sm">✦</div>
                  <h3 className="text-sm uppercase tracking-[0.2em] font-black text-slate-400">Capabilities</h3>
                </div>
                <div className="grid grid-cols-1 gap-2">
                  {[
                    'Multi-file Codebase Generation',
                    'Production-ready Best Practices',
                    'Dynamic System Design',
                    'Real-time Visual Updates',
                    'Swarm Intelligent Orchestration'
                  ].map(cap => (
                    <div key={cap} className="flex items-center gap-2 text-[10px] font-bold text-slate-400">
                      <span className="text-emerald-500">✓</span>
                      <span>{cap}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <footer className="text-center pt-8">
            <p className="text-[10px] font-black text-slate-600 uppercase tracking-[0.3em]">
              Authorized Environment · v2.4.0-premium
            </p>
          </footer>
        </div>

        {/* Build Success Overlay */}
        {apiResult && !isBuilding && !ideVisible && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-xl animate-in fade-in duration-500">
            <div className="glass p-12 rounded-[2.5rem] border-white/10 max-w-lg w-full text-center space-y-8 shadow-2xl">
              <div className="w-24 h-24 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center mx-auto">
                <span className="text-4xl">🚀</span>
              </div>
              <div className="space-y-2">
                <h2 className="text-3xl font-black tracking-tight">Mission Accomplished</h2>
                <p className="text-slate-400 font-medium">Your architectural vision has been materialized into code.</p>
              </div>
              <button
                onClick={() => setIdeVisible(true)}
                className="w-full py-5 rounded-2xl bg-emerald-500 text-slate-950 font-black text-lg tracking-widest uppercase hover:bg-emerald-400 transition-all shadow-lg hover:shadow-emerald-500/25"
              >
                Launch Editor →
              </button>
            </div>
          </div>
        )}
      </div>
    )
  }

  // IDE UI
  return (
    <div id="ide" className="flex flex-col" style={{ height: '100vh' }}>
      <div
        className="flex items-center gap-3 px-4 shrink-0"
        style={{ height: 40, background: '#0d1117', borderBottom: '1px solid rgba(255,255,255,.07)' }}
      >
        <span className="font-extrabold text-sm tracking-tight heading" style={{ color: 'var(--accent)' }}>
          ✦ AI Editor
        </span>
        <span className="mono text-[10px] uppercase tracking-wider opacity-40 ml-1">
          {projectName}
        </span>
        <div className="flex-1" />
        <span className="mono text-[10px] px-2 py-0.5 rounded-full glass border-emerald-500/20" style={{ color: 'var(--accent)' }}>
          {previewSrcDoc ? 'HTML/CSS' : `${selectedFw ?? 'React'} + Vite`}
        </span>
        <div className="w-2 h-2 rounded-full glow-pulse" style={{ background: 'var(--accent)' }} />
        <span className="mono text-[10px] opacity-40">
          localhost:5173
        </span>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div
          className="flex flex-col shrink-0 glass"
          style={{ width: 240, borderRight: '1px solid var(--border)', background: 'rgba(2, 6, 23, 0.4)' }}
        >
          <div className="flex justify-between items-center px-4 pt-4 pb-2">
            <span
              className="mono uppercase tracking-[0.2em]"
              style={{ fontSize: 9, color: 'var(--text-muted)', fontWeight: 700 }}
            >
              Explorer
            </span>
            <div className="flex gap-2">
              <button
                className="hover:text-emerald-400 transition-colors cursor-pointer p-1"
                style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.2)' }}
                onClick={() => window.alert('Add file (demo)')}
                type="button"
              >
                📄
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto py-2 px-2 custom-scrollbar">{renderTreeNodes(effectiveTree, 0)}</div>
          <div className="px-4 py-3" style={{ borderTop: '1px solid var(--border)' }}>
            <span className="mono" style={{ fontSize: 9, color: 'var(--text-muted)', opacity: 0.5 }}>
              {fileCount} files scaffolded
            </span>
          </div>
        </div>

        <div className="flex flex-col flex-1 overflow-hidden" style={{ borderRight: '1px solid var(--border)' }}>
          <div
            className="flex items-center gap-1 px-4 shrink-0 glass"
            style={{ height: 44, borderBottom: '1px solid var(--border)' }}
          >
            {([
              { id: 'preview', label: 'Preview' },
              { id: 'code', label: 'Code' },
              { id: 'terminal', label: 'Terminal' },
            ] as const).map((t) => {
              const active = centerTab === t.id
              return (
                <button
                  key={t.id}
                  className={`relative px-6 h-full text-[9px] font-black tracking-[0.2em] uppercase transition-all duration-300 cursor-pointer ${active ? 'text-emerald-400 bg-emerald-500/5' : 'text-slate-500 hover:text-slate-300 hover:bg-white/2'}`}
                  onClick={() => setCenterTab(t.id)}
                  type="button"
                >
                  {t.label}
                  {active && (
                    <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-emerald-500 shadow-[0_0_10px_#10b981]" />
                  )}
                </button>
              )
            })}

            <div className="flex-1" />

            <button
              className={`flex items-center gap-2 px-4 py-1.5 text-[10px] font-black tracking-widest uppercase rounded-xl transition-all duration-300 cursor-pointer border ${selectMode
                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-400 shadow-[0_0_15px_rgba(16,185,129,0.15)]'
                : 'border-white/5 bg-white/2 text-slate-500 hover:bg-white/5'
                }`}
              onClick={() => {
                setSelectMode((v: boolean) => !v)
                setSelectedEl(null)
              }}
              type="button"
            >
              <span className="text-xs">{selectMode ? '●' : '⊕'}</span> <span>{selectMode ? 'Selecting' : 'Select'}</span>
            </button>

            <div className="w-px h-4 mx-3 bg-white/10" />

            <div className="flex bg-white/5 p-1 rounded-lg gap-1">
              <button
                className={`w-8 h-7 flex items-center justify-center rounded-md transition-all cursor-pointer ${!isMobile ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-300'}`}
                onClick={() => setIsMobile(false)}
                title="Desktop View"
                type="button"
              >
                🖥
              </button>
              <button
                className={`w-8 h-7 flex items-center justify-center rounded-md transition-all cursor-pointer ${isMobile ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-300'}`}
                onClick={() => setIsMobile(true)}
                title="Mobile View"
                type="button"
              >
                📱
              </button>
            </div>

            <div className="w-px h-4 mx-3 bg-white/10" />

            <button
              className={`w-8 h-8 flex items-center justify-center rounded-lg transition-all cursor-pointer border ${isFullscreen ? 'border-emerald-500 bg-emerald-500/10 text-emerald-400 shadow-[0_0_10px_rgba(16,185,129,0.2)]' : 'border-white/10 bg-white/5 text-slate-500 hover:text-slate-300 hover:bg-white/10'}`}
              onClick={() => setIsFullscreen(!isFullscreen)}
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen Preview'}
              type="button"
            >
              {isFullscreen ? '⤫' : '⛶'}
            </button>
          </div>

          <div className="flex-1 overflow-auto relative bg-[#020617]">
            {centerTab === 'preview' ? (
              <div className="h-full flex flex-col">
                {selectMode ? (
                  <div
                    className="absolute top-4 left-1/2 -translate-x-1/2 z-10 text-[10px] px-4 py-2 rounded-full glass border-emerald-500/30 text-emerald-400 font-bold mono shadow-2xl"
                  >
                    ⊕ Click UI elements to modify them
                  </div>
                ) : null}

                <div className={`flex-1 relative ${isFullscreen ? 'fixed inset-0 z-50 bg-[#020617] flex flex-col' : ''}`}>
                  {isFullscreen && (
                    <div className="flex items-center justify-between px-6 h-14 border-b border-white/10 glass shrink-0">
                      <div className="flex items-center gap-4">
                        <span className="text-[10px] font-black tracking-[0.3em] uppercase text-emerald-400">Live Preview</span>
                        <div className="w-px h-4 bg-white/10" />
                        <div className="flex gap-2">
                          <button
                            className={`px-3 py-1 text-[9px] font-bold rounded ${!isMobile ? 'bg-white/10 text-white' : 'text-slate-500'}`}
                            onClick={() => setIsMobile(false)}
                          >
                            DESKTOP
                          </button>
                          <button
                            className={`px-3 py-1 text-[9px] font-bold rounded ${isMobile ? 'bg-white/10 text-white' : 'text-slate-500'}`}
                            onClick={() => setIsMobile(true)}
                          >
                            MOBILE
                          </button>
                        </div>
                      </div>
                      <button
                        onClick={() => setIsFullscreen(false)}
                        className="w-10 h-10 flex items-center justify-center rounded-full hover:bg-white/5 text-slate-400 hover:text-white transition-all cursor-pointer text-xl"
                      >
                        ×
                      </button>
                    </div>
                  )}
                  <div
                    className={`transition-all duration-500 ease-out ${isFullscreen ? 'flex-1 overflow-auto p-8' : 'h-full'}`}
                  >
                    <div
                      className="transition-all duration-500 ease-out mx-auto"
                      style={{
                        width: isMobile ? 375 : '100%',
                        height: isFullscreen ? (isMobile ? 667 : '100%') : '100%',
                        borderRadius: isMobile ? 32 : 0,
                        boxShadow: isMobile ? '0 0 0 12px #0f172a, 0 0 60px rgba(0,0,0,0.8)' : 'none',
                        overflow: 'hidden',
                        border: isMobile ? '2px solid rgba(255,255,255,0.05)' : 'none',
                        background: '#fff'
                      }}
                    >
                      {previewSrcDoc ? (
                        <iframe
                          key={previewKey}
                          title="preview"
                          sandbox="allow-same-origin allow-scripts"
                          style={{ width: '100%', height: '100%', border: 'none', background: '#fff' }}
                          srcDoc={previewSrcDoc}
                        />
                      ) : (
                        <div className="h-full flex items-center justify-center text-slate-500 font-medium">
                          Waiting for project build...
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {apiResult ? (
                  <div className="px-6 py-4 glass border-t-0">
                    {(() => {
                      const r: any = (apiResult as any)?.aiReport
                      const ui: any = (apiResult as any)?.uiSpec
                      const provider = (r && (r.llm_provider ?? r.llmProvider)) || '(unknown)'
                      const issuesCount = Array.isArray(r?.issues) ? r.issues.length : 0
                      const pipeline = Array.isArray(r?.pipeline) ? r.pipeline.join(' → ') : ''
                      const reqsRaw = ui?.meta?.requirements
                      const requirements = Array.isArray(reqsRaw)
                        ? (reqsRaw as any[])
                          .filter((x) => typeof x === 'string' && x.trim())
                          .map((s) => String(s).trim())
                        : []
                      const reqPreview = requirements.slice(0, 3).join(' · ')
                      return (
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-1">
                            <div className="mono text-[9px] uppercase tracking-wider text-slate-500">Provider</div>
                            <div className="mono text-xs text-emerald-400 font-bold">{String(provider)}</div>
                          </div>
                          <div className="space-y-1">
                            <div className="mono text-[9px] uppercase tracking-wider text-slate-500">Active Issues</div>
                            <div className={`mono text-xs font-bold ${issuesCount ? 'text-red-400' : 'text-slate-400'}`}>{issuesCount} detected</div>
                          </div>
                          <div className="col-span-2 space-y-1">
                            <div className="mono text-[9px] uppercase tracking-wider text-slate-500">Pipeline Execution</div>
                            <div className="mono text-[10px] text-slate-400">{pipeline}</div>
                          </div>
                        </div>
                      )
                    })()}
                  </div>
                ) : null}
              </div>
            ) : null}

            {centerTab === 'code' ? (
              <div className="h-full flex flex-col">
                <div className="px-4 py-2 border-b border-white/5 bg-white/2 flex items-center">
                  <span className="mono text-[10px] text-emerald-400 font-bold bg-emerald-500/10 px-2 py-0.5 rounded">
                    {activeFileName}
                  </span>
                </div>
                <div className="flex-1 overflow-auto p-4 custom-scrollbar">
                  <pre className="mono text-[12px] leading-relaxed text-slate-300">
                    <code>{activeCode}</code>
                  </pre>
                </div>
              </div>
            ) : null}

            {centerTab === 'terminal' ? (
              <div className="h-full p-6 mono text-[11px] leading-relaxed bg-[#020617]">
                <div className="text-emerald-400 flex items-center gap-2 mb-2">
                  <span className="opacity-50">✦</span>
                  <span>npm run dev</span>
                </div>
                <div className="text-slate-500 mb-1">&gt; {projectName}@1.0.0 dev</div>
                <div className="text-slate-500 mb-4">&gt; vite</div>
                <div className="text-purple-400 font-bold mb-4">VITE v5.x ready in 312 ms</div>
                <div className="flex flex-col gap-1 mb-8">
                  <div className="flex gap-4">
                    <span className="text-slate-500 w-16">Local:</span>
                    <span className="text-emerald-400 underline underline-offset-4 decoration-emerald-500/30">http://localhost:5173/</span>
                  </div>
                  <div className="flex gap-4">
                    <span className="text-slate-500 w-16">Network:</span>
                    <span className="text-emerald-400">http://192.168.1.5:5173/</span>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-emerald-500 font-bold">❯</span>
                  <div className="blink w-2 h-4 bg-emerald-500/70"></div>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col shrink-0 glass" style={{ width: 280, background: 'rgba(2, 6, 23, 0.4)' }}>
          <div className="flex items-center gap-1 px-4 shrink-0 bg-white/2" style={{ height: 44, borderBottom: '1px solid var(--border)' }}>
            {([
              { id: 'console', label: 'Console' },
              { id: 'logs', label: 'Dashboard' },
              { id: 'component', label: 'Component' },
            ] as const).map((t) => {
              const active = rightTab === t.id
              return (
                <button
                  key={t.id}
                  className={`relative flex-1 h-full text-[9px] font-black tracking-[0.2em] uppercase transition-all duration-300 cursor-pointer ${active ? 'text-emerald-400 bg-emerald-500/5' : 'text-slate-500 hover:text-slate-300 hover:bg-white/2'}`}
                  onClick={() => setRightTab(t.id)}
                  type="button"
                >
                  {t.label}
                  {active && (
                    <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-emerald-500 shadow-[0_0_10px_#10b981]" />
                  )}
                </button>
              )
            })}
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar">
            {rightTab === 'component' ? (
              <div className="p-4">
                <div className="mono uppercase tracking-[0.2em] mb-4" style={{ fontSize: 9, color: 'var(--text-muted)', fontWeight: 700 }}>
                  Hierarchy
                </div>
                <div className="mono text-[11px] space-y-2">
                  <div className="text-purple-400 font-bold">App</div>
                  <div className="text-slate-500 pl-4 border-l border-white/5 py-1">
                    <div className="flex items-center gap-2">
                      <span className="opacity-30">├</span>
                      <span>Navbar</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="opacity-30">└</span>
                      <span className="text-slate-400">Hero</span>
                    </div>
                    <div className="flex items-center gap-2 pl-6">
                      <span className="opacity-20">└</span>
                      <span className="text-emerald-400/70 text-[10px]">button.btn-primary</span>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}

            {rightTab === 'console' ? (
              <div className="py-1">
                {logs.map((l, idx) => (
                  <div key={idx} className="flex gap-2 items-start px-3 py-1" style={{ borderBottom: '1px solid rgba(255,255,255,.03)' }}>
                    <span className="mono shrink-0 mt-0.5" style={{ fontSize: 10, color: 'rgba(255,255,255,.2)' }}>
                      {l.t}
                    </span>
                    <span className="mono leading-relaxed" style={{ fontSize: 11, color: logColor[l.type] ?? logColor.info }}>
                      {l.msg}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            {rightTab === 'logs' ? (
              <div className="p-3">
                <div className="mb-3">
                  <div className="mono uppercase tracking-widest" style={{ fontSize: 10, color: 'rgba(255,255,255,.3)' }}>
                    Dashboard
                  </div>
                  <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.35)' }}>
                    total generations: {history.length}
                  </div>
                  <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.35)' }}>
                    last activity:{' '}
                    {(() => {
                      const latest = history
                        .map((g) => g.updatedAt || g.createdAt)
                        .filter(Boolean)
                        .map((s) => new Date(String(s)).getTime())
                        .filter((n) => Number.isFinite(n))
                        .reduce((a, b) => Math.max(a, b), 0)
                      return latest ? new Date(latest).toLocaleString() : '—'
                    })()}
                  </div>
                </div>

                <div className="flex items-center gap-2 mb-2">
                  <div className="mono uppercase tracking-widest" style={{ fontSize: 10, color: 'rgba(255,255,255,.3)' }}>
                    Recent generations
                  </div>
                  <div className="flex-1" />
                  <button
                    className="mono text-[10px] px-2 py-1 rounded cursor-pointer"
                    style={{ background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.08)', color: 'rgba(255,255,255,.55)' }}
                    onClick={() => void loadHistory()}
                    type="button"
                  >
                    Refresh
                  </button>
                </div>

                {historyLoading ? (
                  <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                    Loading…
                  </div>
                ) : null}

                {historyError ? (
                  <div className="mono text-xs" style={{ color: '#f87171' }}>
                    {historyError}
                  </div>
                ) : null}

                {!historyLoading && !historyError && history.length === 0 ? (
                  <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                    No generations yet.
                  </div>
                ) : null}

                <div className="flex flex-col gap-2">
                  {history.slice(0, 20).map((g) => (
                    <div
                      key={(g.generationId ?? '') + ':' + (g.createdAt ?? '')}
                      className="rounded-md p-2"
                      style={{
                        background:
                          selectedGenerationId && g.generationId && selectedGenerationId === g.generationId
                            ? 'rgba(110,231,183,.08)'
                            : 'rgba(255,255,255,.03)',
                        border:
                          selectedGenerationId && g.generationId && selectedGenerationId === g.generationId
                            ? '1px solid rgba(110,231,183,.35)'
                            : '1px solid rgba(255,255,255,.06)',
                        cursor: g.generationId ? 'pointer' : 'default',
                      }}
                      title={g.prompt ?? ''}
                      onClick={() => {
                        if (!g.generationId) return
                        setSelectedGenerationId(g.generationId)
                        void loadAudit(g.generationId)
                        void loadVersions(g.generationId)
                      }}
                    >
                      <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.35)' }}>
                        {g.createdAt ? new Date(g.createdAt).toLocaleString() : ''}
                      </div>
                      <div className="mono text-xs" style={{ color: '#6ee7b7', wordBreak: 'break-all' }}>
                        {g.generationId ?? '(unknown)'}
                      </div>
                      <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.45)' }}>
                        status: {g.status ?? 'unknown'}
                      </div>
                    </div>
                  ))}
                </div>

                {selectedGenerationId ? (
                  <div className="mt-3">
                    <div className="flex items-center gap-2 mb-2">
                      <div className="mono uppercase tracking-widest" style={{ fontSize: 10, color: 'rgba(255,255,255,.3)' }}>
                        Audit events
                      </div>
                      <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.35)', wordBreak: 'break-all' }}>
                        {selectedGenerationId}
                      </div>
                      <div className="flex-1" />
                      <button
                        className="mono text-[10px] px-2 py-1 rounded cursor-pointer"
                        style={{ background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.08)', color: 'rgba(255,255,255,.55)' }}
                        onClick={() => void loadAudit(selectedGenerationId)}
                        type="button"
                      >
                        Refresh
                      </button>
                    </div>

                    {auditLoading ? (
                      <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                        Loading…
                      </div>
                    ) : null}

                    {auditError ? (
                      <div className="mono text-xs" style={{ color: '#f87171' }}>
                        {auditError}
                      </div>
                    ) : null}

                    {!auditLoading && !auditError && auditEvents.length === 0 ? (
                      <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                        No audit events.
                      </div>
                    ) : null}

                    <div className="flex flex-col gap-1">
                      {auditEvents.map((e) => {
                        let detailsText = ''
                        try {
                          const s = e.details ? JSON.stringify(e.details) : ''
                          detailsText = s.length > 160 ? s.slice(0, 160) + '…' : s
                        } catch {
                          detailsText = ''
                        }

                        return (
                          <div
                            key={(e.eventId ?? '') + ':' + (e.timestamp ?? '')}
                            className="rounded-md p-2"
                            style={{ background: 'rgba(255,255,255,.02)', border: '1px solid rgba(255,255,255,.05)' }}
                          >
                            <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.35)' }}>
                              {e.timestamp ? new Date(e.timestamp).toLocaleString() : ''}
                            </div>
                            <div className="mono text-xs" style={{ color: '#a78bfa' }}>
                              {e.type ?? 'EVENT'}
                              {typeof e.durationMs === 'number' ? (
                                <span style={{ color: 'rgba(255,255,255,.4)' }}> · {e.durationMs}ms</span>
                              ) : null}
                            </div>
                            {detailsText ? (
                              <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.45)', wordBreak: 'break-word' }}>
                                {detailsText}
                              </div>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : null}

                {selectedGenerationId ? (
                  <div className="mt-3">
                    <div className="flex items-center gap-2 mb-2">
                      <div className="mono uppercase tracking-widest" style={{ fontSize: 10, color: 'rgba(255,255,255,.3)' }}>
                        Versions
                      </div>
                      <div className="flex-1" />
                      <button
                        className="mono text-[10px] px-2 py-1 rounded cursor-pointer"
                        style={{ background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.08)', color: 'rgba(255,255,255,.55)' }}
                        onClick={() => void loadVersions(selectedGenerationId)}
                        type="button"
                      >
                        Refresh
                      </button>
                    </div>

                    {versionsLoading ? (
                      <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                        Loading…
                      </div>
                    ) : null}

                    {versionsError ? (
                      <div className="mono text-xs" style={{ color: '#f87171' }}>
                        {versionsError}
                      </div>
                    ) : null}

                    {!versionsLoading && !versionsError && versions ? (
                      <div className="mono text-[10px] mb-2" style={{ color: 'rgba(255,255,255,.45)' }}>
                        activeVersion: {typeof versions.activeVersion === 'number' ? versions.activeVersion : 'unknown'}
                      </div>
                    ) : null}

                    {!versionsLoading && !versionsError && (!versions || !versions.codeVersions || versions.codeVersions.length === 0) ? (
                      <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                        No versions.
                      </div>
                    ) : null}

                    <div className="flex flex-col gap-1">
                      {(versions?.codeVersions ?? []).map((v) => {
                        const ver = typeof v.version === 'number' ? v.version : null
                        const isActive = ver !== null && ver === versions?.activeVersion
                        return (
                          <div
                            key={`code-v-${String(v.version)}-${String(v.createdAt ?? '')}`}
                            className="rounded-md p-2 flex items-start gap-2"
                            style={{ background: 'rgba(255,255,255,.02)', border: '1px solid rgba(255,255,255,.05)' }}
                          >
                            <div className="flex-1">
                              <div className="mono text-xs" style={{ color: '#6ee7b7' }}>
                                code v{ver ?? '?'}{isActive ? ' (active)' : ''}
                              </div>
                              <div className="mono text-[10px]" style={{ color: 'rgba(255,255,255,.35)' }}>
                                {v.createdAt ? new Date(v.createdAt).toLocaleString() : ''}
                              </div>
                            </div>
                            {!isActive && ver !== null ? (
                              <button
                                className="mono text-[10px] px-2 py-1 rounded cursor-pointer"
                                style={{ background: 'rgba(110,231,183,.08)', border: '1px solid rgba(110,231,183,.25)', color: '#6ee7b7' }}
                                onClick={() => void doRollback(selectedGenerationId, ver)}
                                type="button"
                              >
                                Set active
                              </button>
                            ) : null}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex flex-col shrink-0" style={{ height: 210, background: '#0d1117', borderTop: '1px solid rgba(255,255,255,.07)' }}>
        {diffVisible ? (
          <div
            className="flex items-center gap-3 px-3 py-1 shrink-0"
            style={{ borderBottom: '1px solid rgba(255,255,255,.07)', background: 'rgba(251,191,36,.04)' }}
          >
            <div className="flex gap-3 mono text-xs">
              {diffEdits.map((e) => (
                <span key={e.file} style={{ color: 'rgba(255,255,255,.35)' }}>
                  {e.file} <span style={{ color: '#34d399' }}>+{e.added}</span>{' '}
                  <span style={{ color: '#f87171' }}>-{e.removed}</span>
                </span>
              ))}
            </div>
            <div className="flex-1" />
            <button
              className="text-xs px-3 py-1 rounded cursor-pointer"
              style={{ background: 'rgba(110,231,183,.1)', border: '1px solid rgba(110,231,183,.25)', color: '#6ee7b7' }}
              onClick={() => setDiffVisible(false)}
              type="button"
            >
              ✓ Accept
            </button>
            <button
              className="text-xs px-3 py-1 rounded cursor-pointer"
              style={{ background: 'rgba(248,113,113,.07)', border: '1px solid rgba(248,113,113,.25)', color: '#f87171' }}
              onClick={() => setDiffVisible(false)}
              type="button"
            >
              ✗ Reject
            </button>
          </div>
        ) : null}

        <div className="flex-1 overflow-y-auto flex flex-col gap-2 p-3" style={{ scrollBehavior: 'smooth' }}>
          {chatMessages.map((m, idx) => {
            const isAI = m.role === 'ai'
            return (
              <div key={idx} className="flex items-start gap-2 fade-up">
                <div
                  className="w-5 h-5 rounded-full shrink-0 flex items-center justify-center font-bold mt-0.5"
                  style={{
                    background: isAI ? 'linear-gradient(135deg,#6ee7b7,#34d399)' : 'rgba(255,255,255,.1)',
                    color: isAI ? '#000' : 'rgba(255,255,255,.6)',
                    fontSize: 10,
                  }}
                >
                  {isAI ? '✦' : 'U'}
                </div>
                <div>
                  <span className="mono leading-relaxed" style={{ fontSize: 12, color: isAI ? 'rgba(255,255,255,.75)' : 'rgba(255,255,255,.5)' }}>
                    {m.text}
                  </span>
                  {m.edits ? (
                    <div className="flex gap-1 mt-1">
                      {m.edits.map((e) => (
                        <span
                          key={e.file}
                          className="mono px-2 py-0.5 rounded"
                          style={{ fontSize: 10, background: 'rgba(255,255,255,.05)', color: 'rgba(255,255,255,.3)' }}
                        >
                          {e.file} <span style={{ color: '#34d399' }}>+{e.added}</span>{' '}
                          <span style={{ color: '#f87171' }}>-{e.removed}</span>
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            )
          })}
        </div>

        <div className="flex gap-2 items-end px-3 pb-3 shrink-0" style={{ borderTop: '1px solid rgba(255,255,255,.06)' }}>
          <div className="flex-1 rounded-xl p-2" style={{ background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.09)' }}>
            {selectedEl ? (
              <div className="flex items-center gap-2 mb-2">
                <span className="mono text-xs px-2 py-0.5 rounded font-bold" style={{ background: 'rgba(110,231,183,.12)', color: '#6ee7b7' }}>
                  ⊕ {selectedEl}
                </span>
                <button
                  className="text-sm leading-none cursor-pointer"
                  style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.25)' }}
                  onClick={() => setSelectedEl(null)}
                  type="button"
                >
                  ×
                </button>
              </div>
            ) : null}

            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') sendChat()
              }}
              placeholder={selectedEl ? `What to do with "${selectedEl}"?` : 'Ask AI to modify your app… (Enter to send)'}
              className="mono text-xs w-full"
              style={{ background: 'none', border: 'none', outline: 'none', color: '#f1f5f9' }}
            />
          </div>
          <button
            className="flex items-center justify-center rounded-xl shrink-0 cursor-pointer text-base"
            style={{
              width: 38,
              height: 38,
              background: chatInput.trim() ? '#6ee7b7' : 'rgba(255,255,255,.05)',
              border: 'none',
              color: chatInput.trim() ? '#000' : 'rgba(255,255,255,.2)',
              transition: 'transform .15s',
            }}
            onClick={sendChat}
            type="button"
            aria-label="Send"
          >
            ↑
          </button>
        </div>
      </div>
    </div>
  )
}
