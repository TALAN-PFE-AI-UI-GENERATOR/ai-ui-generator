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
      <div id="onboarding" className="flex items-center justify-center min-h-screen">
        <div className="w-[560px] relative">
          <div
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[480px] h-[260px] pointer-events-none"
            style={{
              background: 'radial-gradient(ellipse,rgba(110,231,183,.07) 0%,transparent 70%)',
            }}
          ></div>

          <div id="step-pills" className="flex justify-center items-center gap-2 mb-9">
            {pillTitles.map((title, i) => {
              const active = i <= currentStep
              return (
                <div key={title} className="flex items-center gap-1">
                  <div
                    className="w-6 h-6 rounded-full flex items-center justify-center mono font-bold"
                    style={{
                      fontSize: 11,
                      background: active ? '#6ee7b7' : 'rgba(255,255,255,.05)',
                      color: active ? '#000' : 'rgba(255,255,255,.25)',
                    }}
                  >
                    {i + 1}
                  </div>
                  <span
                    className="font-semibold"
                    style={{ fontSize: 12, color: active ? '#6ee7b7' : 'rgba(255,255,255,.25)' }}
                  >
                    {title}
                  </span>
                  {i < 3 ? (
                    <div
                      className="mx-1"
                      style={{ width: 20, height: 1, background: i < currentStep ? '#6ee7b7' : 'rgba(255,255,255,.1)' }}
                    />
                  ) : null}
                </div>
              )
            })}
          </div>

          <div
            className="rounded-2xl p-9"
            style={{ background: 'rgba(255,255,255,.03)', border: '1px solid rgba(255,255,255,.08)' }}
          >
            {currentStep === 0 ? (
              <div>
                <h2 className="text-2xl font-extrabold text-slate-100 mb-1">Start a new project</h2>
                <p className="text-sm mb-7" style={{ color: 'rgba(255,255,255,.35)' }}>
                  Upload designs, wireframes, PDFs or describe your idea
                </p>

                <div
                  id="dropzone"
                  className="rounded-xl p-9 text-center cursor-pointer mb-5"
                  style={{
                    border: '2px dashed rgba(110,231,183,.25)',
                    background: 'rgba(110,231,183,.02)',
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={onDrop}
                >
                  <div className="text-4xl mb-3">↑</div>
                  <div className="text-sm mb-1" style={{ color: 'rgba(255,255,255,.5)' }}>
                    Drag & drop files here
                  </div>
                  <div className="text-xs" style={{ color: 'rgba(255,255,255,.25)' }}>
                    PNG · JPG · PDF · TXT · Figma exports
                  </div>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  className="hidden"
                  multiple
                  onChange={(e) => {
                    onDropFiles(Array.from(e.target.files || []))
                    // Allow selecting the same file again (browser otherwise won't fire onChange).
                    e.currentTarget.value = ''
                  }}
                />

                <div id="dropped-list" className="mb-4">
                  {droppedFiles.map((f) => (
                    <div
                      key={f.name + ':' + f.size}
                      className="flex items-center gap-2 mono text-xs px-3 py-1 rounded-md mb-1"
                      style={{ background: 'rgba(110,231,183,.07)' }}
                    >
                      <span style={{ color: '#6ee7b7' }}>✓</span>
                      <span style={{ color: 'rgba(255,255,255,.6)' }}>{f.name}</span>
                    </div>
                  ))}
                </div>

                <div className="flex gap-2 mb-6">
                  <button
                    onClick={() => {
                      // demo chips: no actual file, only for look
                      setDroppedFiles((prev) => prev)
                    }}
                    className="mono text-xs px-3 py-1 rounded-md cursor-pointer"
                    style={{
                      background: 'rgba(255,255,255,.04)',
                      border: '1px solid rgba(255,255,255,.08)',
                      color: 'rgba(255,255,255,.4)',
                    }}
                    type="button"
                  >
                    + wireframe.png
                  </button>
                  <button
                    onClick={() => setDroppedFiles((prev) => prev)}
                    className="mono text-xs px-3 py-1 rounded-md cursor-pointer"
                    style={{
                      background: 'rgba(255,255,255,.04)',
                      border: '1px solid rgba(255,255,255,.08)',
                      color: 'rgba(255,255,255,.4)',
                    }}
                    type="button"
                  >
                    + design.pdf
                  </button>
                  <button
                    onClick={() => setDroppedFiles((prev) => prev)}
                    className="mono text-xs px-3 py-1 rounded-md cursor-pointer"
                    style={{
                      background: 'rgba(255,255,255,.04)',
                      border: '1px solid rgba(255,255,255,.08)',
                      color: 'rgba(255,255,255,.4)',
                    }}
                    type="button"
                  >
                    + notes.txt
                  </button>
                </div>

                <button
                  onClick={() => goStep(1)}
                  className="w-full py-3 rounded-xl font-bold text-sm text-black cursor-pointer"
                  style={{ background: '#6ee7b7' }}
                  type="button"
                >
                  Continue →
                </button>
              </div>
            ) : null}

            {currentStep === 1 ? (
              <div>
                <h2 className="text-2xl font-extrabold text-slate-100 mb-1">Choose your framework</h2>
                <p className="text-sm mb-6" style={{ color: 'rgba(255,255,255,.35)' }}>
                  I'll scaffold and configure everything for you
                </p>

                <div id="fw-grid" className="grid grid-cols-2 gap-2 mb-6">
                  {FRAMEWORKS.map((fw) => (
                    <button
                      key={fw}
                      className={
                        'fw-btn text-sm font-semibold text-left px-3 py-3 rounded-xl cursor-pointer ' +
                        (selectedFw === fw ? 'selected' : '')
                      }
                      style={{
                        background: 'rgba(255,255,255,.04)',
                        border: '1px solid rgba(255,255,255,.07)',
                        color: 'rgba(255,255,255,.55)',
                        fontFamily: 'Syne,sans-serif',
                        transition: 'all .2s',
                      }}
                      onClick={() => setSelectedFw(fw)}
                      type="button"
                    >
                      {fw}
                    </button>
                  ))}
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => goStep(0)}
                    className="flex-1 py-3 rounded-xl text-sm cursor-pointer"
                    style={{
                      background: 'rgba(255,255,255,.04)',
                      border: '1px solid rgba(255,255,255,.08)',
                      color: 'rgba(255,255,255,.4)',
                    }}
                    type="button"
                  >
                    ← Back
                  </button>
                  <button
                    onClick={() => goStep(2)}
                    className="flex-[2] py-3 rounded-xl font-bold text-sm cursor-pointer"
                    style={{
                      background: selectedFw ? '#6ee7b7' : 'rgba(255,255,255,.07)',
                      color: selectedFw ? '#000' : 'rgba(255,255,255,.25)',
                    }}
                    disabled={!selectedFw}
                    type="button"
                  >
                    Continue →
                  </button>
                </div>
              </div>
            ) : null}

            {currentStep === 2 ? (
              <div>
                <h2 className="text-2xl font-extrabold text-slate-100 mb-1">A few questions</h2>
                <p className="text-sm mb-6" style={{ color: 'rgba(255,255,255,.35)' }}>
                  Help me understand your project better
                </p>

                <div className="flex flex-col gap-4 mb-6">
                  <div>
                    <label
                      className="block mono uppercase tracking-widest mb-1"
                      style={{ fontSize: 10, color: 'rgba(255,255,255,.5)', fontWeight: 700 }}
                    >
                      Project name
                    </label>
                    <input
                      value={projectName}
                      onChange={(e) => setProjectName(e.target.value)}
                      className="mono text-xs w-full px-3 py-2 rounded-lg"
                      style={{
                        background: 'rgba(255,255,255,.04)',
                        border: '1px solid rgba(255,255,255,.09)',
                        color: '#f1f5f9',
                      }}
                    />
                  </div>
                  <div>
                    <label
                      className="block mono uppercase tracking-widest mb-1"
                      style={{ fontSize: 10, color: 'rgba(255,255,255,.5)', fontWeight: 700 }}
                    >
                      What are you building?
                    </label>
                    <input
                      value={buildingWhat}
                      onChange={(e) => setBuildingWhat(e.target.value)}
                      className="mono text-xs w-full px-3 py-2 rounded-lg"
                      style={{
                        background: 'rgba(255,255,255,.04)',
                        border: '1px solid rgba(255,255,255,.09)',
                        color: '#f1f5f9',
                      }}
                    />
                  </div>
                  <div>
                    <label
                      className="block mono uppercase tracking-widest mb-1"
                      style={{ fontSize: 10, color: 'rgba(255,255,255,.5)', fontWeight: 700 }}
                    >
                      Need authentication?
                    </label>
                    <input
                      value={authNeed}
                      onChange={(e) => setAuthNeed(e.target.value)}
                      className="mono text-xs w-full px-3 py-2 rounded-lg"
                      style={{
                        background: 'rgba(255,255,255,.04)',
                        border: '1px solid rgba(255,255,255,.09)',
                        color: '#f1f5f9',
                      }}
                    />
                  </div>
                  <div>
                    <label
                      className="block mono uppercase tracking-widest mb-1"
                      style={{ fontSize: 10, color: 'rgba(255,255,255,.5)', fontWeight: 700 }}
                    >
                      Styling approach?
                    </label>
                    <input
                      value={stylingApproach}
                      onChange={(e) => setStylingApproach(e.target.value)}
                      className="mono text-xs w-full px-3 py-2 rounded-lg"
                      style={{
                        background: 'rgba(255,255,255,.04)',
                        border: '1px solid rgba(255,255,255,.09)',
                        color: '#f1f5f9',
                      }}
                    />
                  </div>

                  <div>
                    <label
                      className="block mono uppercase tracking-widest mb-1"
                      style={{ fontSize: 10, color: 'rgba(255,255,255,.5)', fontWeight: 700 }}
                    >
                      Prompt (optional)
                    </label>
                    <textarea
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      rows={4}
                      className="mono text-xs w-full px-3 py-2 rounded-lg"
                      style={{
                        background: 'rgba(255,255,255,.04)',
                        border: '1px solid rgba(255,255,255,.09)',
                        color: '#f1f5f9',
                        resize: 'vertical',
                      }}
                      placeholder="Describe what you want (e.g., Login page with email/password + remember me).\n\nFor HTML/CSS output: Return index.html and styles.css for a simple landing page in HTML and CSS."
                    />
                    <div className="mono text-[10px] mt-1" style={{ color: 'rgba(255,255,255,.35)' }}>
                      If empty, we auto-generate a prompt from the questions above.
                    </div>
                    <button
                      type="button"
                      className="mono text-[10px] mt-2 px-2 py-1 rounded"
                      style={{ background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.08)', color: 'rgba(255,255,255,.65)' }}
                      onClick={() =>
                        setCustomPrompt(
                          'Return index.html and styles.css for a simple landing page in HTML and CSS. Do not use React or TSX.',
                        )
                      }
                    >
                      Use HTML/CSS example prompt
                    </button>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    onClick={() => goStep(1)}
                    className="flex-1 py-3 rounded-xl text-sm cursor-pointer"
                    style={{
                      background: 'rgba(255,255,255,.04)',
                      border: '1px solid rgba(255,255,255,.08)',
                      color: 'rgba(255,255,255,.4)',
                    }}
                    type="button"
                  >
                    ← Back
                  </button>
                  <button
                    onClick={() => goStep(3)}
                    className="flex-[2] py-3 rounded-xl font-bold text-sm cursor-pointer text-black"
                    style={{ background: '#6ee7b7' }}
                    type="button"
                  >
                    Generate Project →
                  </button>
                </div>
              </div>
            ) : null}

            {currentStep === 3 ? (
              <div className="text-center py-6">
                <div className="spin text-5xl inline-block mb-5">⚙</div>
                <h2 className="text-xl font-extrabold text-slate-100 mb-2">Building your project…</h2>
                <p className="mono text-xs mb-4" style={{ color: 'rgba(255,255,255,.35)' }}>
                  {buildMsg}
                </p>
                <div className="rounded-full h-[5px] mb-3" style={{ background: 'rgba(255,255,255,.06)' }}>
                  <div
                    className="h-full rounded-full progress-bar"
                    style={{
                      width: `${buildPct}%`,
                      background: 'linear-gradient(90deg,#6ee7b7,#34d399)',
                    }}
                  ></div>
                </div>
                <span className="mono text-xs" style={{ color: '#6ee7b7' }}>
                  {Math.floor(buildPct)}%
                </span>

                {apiResult && !buildError ? (
                  <div className="mt-3 mono text-xs" style={{ color: 'rgba(255,255,255,.45)' }}>
                    generationId: <span style={{ color: '#6ee7b7' }}>{apiResult.generationId ?? '(unknown)'}</span>
                    {sentPrompt ? (
                      <div className="mt-2" style={{ color: 'rgba(255,255,255,.35)' }}>
                        prompt:{' '}
                        <span style={{ color: 'rgba(255,255,255,.55)' }}>
                          {sentPrompt.slice(0, 180)}
                          {sentPrompt.length > 180 ? '…' : ''}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {buildError ? (
                  <div className="mt-6 text-left p-3 rounded-lg" style={{ background: 'rgba(248,113,113,.07)', border: '1px solid rgba(248,113,113,.25)' }}>
                    <div className="mono text-xs" style={{ color: '#f87171' }}>
                      Build failed: {buildError}
                    </div>
                    <button
                      className="mt-3 w-full py-2 rounded-md font-bold text-sm text-black"
                      style={{ background: '#6ee7b7' }}
                      onClick={() => goStep(2)}
                      type="button"
                    >
                      Back to questions
                    </button>
                  </div>
                ) : null}

                {!buildError && !isBuilding ? (
                  <button
                    className="mt-6 w-full py-3 rounded-xl font-bold text-sm text-black"
                    style={{ background: '#6ee7b7' }}
                    onClick={() => setIdeVisible(true)}
                    type="button"
                  >
                    Open IDE
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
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
        <span className="font-extrabold text-sm tracking-tight" style={{ color: '#6ee7b7' }}>
          ✦ AI Editor
        </span>
        <span className="mono text-xs" style={{ color: 'rgba(255,255,255,.25)' }}>
          {projectName}
        </span>
        <div className="flex-1" />
        <span className="mono text-xs px-2 py-1 rounded" style={{ background: 'rgba(110,231,183,.12)', color: '#6ee7b7' }}>
          {previewSrcDoc ? 'HTML/CSS' : `${selectedFw ?? 'React'} + Vite`}
        </span>
        <div className="w-2 h-2 rounded-full" style={{ background: '#34d399', boxShadow: '0 0 6px #34d399' }} />
        <span className="mono text-xs" style={{ color: 'rgba(255,255,255,.25)' }}>
          localhost:5173
        </span>
      </div>

      <div className="flex flex-1 overflow-hidden">
        <div
          className="flex flex-col shrink-0"
          style={{ width: 210, background: '#0d1117', borderRight: '1px solid rgba(255,255,255,.07)' }}
        >
          <div className="flex justify-between items-center px-3 pt-2 pb-1">
            <span
              className="mono uppercase tracking-widest"
              style={{ fontSize: 10, color: 'rgba(255,255,255,.3)', fontWeight: 700 }}
            >
              Explorer
            </span>
            <div className="flex gap-1">
              <button
                className="text-sm px-1 rounded cursor-pointer"
                style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.3)' }}
                onClick={() => window.alert('Add file (demo)')}
                type="button"
              >
                📄+
              </button>
              <button
                className="text-sm px-1 rounded cursor-pointer"
                style={{ background: 'none', border: 'none', color: 'rgba(255,255,255,.3)' }}
                onClick={() => window.alert('Add folder (demo)')}
                type="button"
              >
                📁+
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto py-1 px-1">{renderTreeNodes(effectiveTree, 0)}</div>
          <div className="px-3 py-2" style={{ borderTop: '1px solid rgba(255,255,255,.05)' }}>
            <span className="mono" style={{ fontSize: 10, color: 'rgba(255,255,255,.2)' }}>
              {fileCount} files
            </span>
          </div>
        </div>

        <div className="flex flex-col flex-1 overflow-hidden" style={{ borderRight: '1px solid rgba(255,255,255,.07)' }}>
          <div
            className="flex items-center gap-1 px-2 shrink-0"
            style={{ height: 38, background: '#0d1117', borderBottom: '1px solid rgba(255,255,255,.07)' }}
          >
            {([
              { id: 'preview', label: '⬡ Preview' },
              { id: 'code', label: '⟨/⟩ Code' },
              { id: 'terminal', label: '$ Terminal' },
            ] as const).map((t) => {
              const active = centerTab === t.id
              return (
                <button
                  key={t.id}
                  className={
                    'center-tab px-4 py-1 text-xs font-semibold border-none bg-transparent cursor-pointer rounded-t ' +
                    (active ? '' : 'tab-inactive')
                  }
                  style={{
                    borderBottom: active ? '2px solid #6ee7b7' : '2px solid transparent',
                    color: active ? '#6ee7b7' : undefined,
                  }}
                  onClick={() => setCenterTab(t.id)}
                  type="button"
                >
                  {t.label}
                </button>
              )
            })}

            <div className="flex-1" />

            <button
              className="flex items-center gap-1 px-3 py-1 text-xs font-semibold rounded-md cursor-pointer"
              style={{
                border: '1px solid ' + (selectMode ? 'rgba(110,231,183,.35)' : 'transparent'),
                color: selectMode ? '#6ee7b7' : 'rgba(255,255,255,.35)',
                background: selectMode ? 'rgba(110,231,183,.1)' : 'transparent',
                transition: 'all .15s',
              }}
              onClick={() => {
                setSelectMode((v) => !v)
                setSelectedEl(null)
              }}
              type="button"
            >
              <span style={{ fontSize: 15 }}>⊕</span> <span>{selectMode ? 'Selecting…' : 'Select'}</span>
            </button>

            <div className="w-px h-4 mx-2" style={{ background: 'rgba(255,255,255,.07)' }} />

            <button
              className="text-base px-2 py-1 rounded cursor-pointer"
              style={{ background: !isMobile ? 'rgba(255,255,255,.08)' : 'transparent', border: 'none', color: !isMobile ? '#f1f5f9' : 'rgba(255,255,255,.3)' }}
              onClick={() => setIsMobile(false)}
              type="button"
            >
              🖥
            </button>
            <button
              className="text-base px-2 py-1 rounded cursor-pointer"
              style={{ background: isMobile ? 'rgba(255,255,255,.08)' : 'transparent', border: 'none', color: isMobile ? '#f1f5f9' : 'rgba(255,255,255,.3)' }}
              onClick={() => setIsMobile(true)}
              type="button"
            >
              📱
            </button>
          </div>

          <div className="flex-1 overflow-auto relative" style={{ background: centerTab === 'code' ? '#0d1117' : '#0a0f1a' }}>
            {centerTab === 'preview' ? (
              <div className="h-full">
                {selectMode ? (
                  <div
                    className="sticky top-2 mx-2 z-10 text-xs px-3 py-2 rounded-lg mono"
                    style={{ background: 'rgba(110,231,183,.09)', border: '1px solid rgba(110,231,183,.25)', color: '#6ee7b7' }}
                  >
                    ⊕ Click any element to reference it in chat
                  </div>
                ) : null}

                <div className="relative h-full">
                  <div
                    style={{
                      width: isMobile ? 375 : '100%',
                      height: '100%',
                      maxWidth: '100%',
                      margin: isMobile ? '20px auto' : 0,
                      border: isMobile ? '1px solid rgba(255,255,255,.1)' : 'none',
                      borderRadius: isMobile ? 12 : 0,
                      overflow: 'hidden',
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
                      <>
                        <nav style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 24px', background: '#1e293b', fontFamily: 'sans-serif' }}>
                          <span style={{ color: '#6ee7b7', fontWeight: 700, fontSize: 15 }}>MyApp</span>
                          <div style={{ display: 'flex', gap: 18 }}>
                            <a href="#" onClick={(e) => e.preventDefault()} style={{ color: 'rgba(255,255,255,.55)', textDecoration: 'none', fontSize: 13 }}>
                              Home
                            </a>
                            <a href="#" onClick={(e) => e.preventDefault()} style={{ color: 'rgba(255,255,255,.55)', textDecoration: 'none', fontSize: 13 }}>
                              About
                            </a>
                            <a href="#" onClick={(e) => e.preventDefault()} style={{ color: 'rgba(255,255,255,.55)', textDecoration: 'none', fontSize: 13 }}>
                              Contact
                            </a>
                          </div>
                        </nav>
                        <div style={{ textAlign: 'center', padding: '64px 24px', background: 'linear-gradient(135deg,#0f172a 0%,#1a0a2e 100%)', fontFamily: 'sans-serif' }}>
                          <h1 style={{ color: '#f1f5f9', fontSize: 30, marginBottom: 12, fontWeight: 800 }}>Welcome to My App</h1>
                          <p style={{ color: 'rgba(255,255,255,.45)', marginBottom: 28, fontSize: 14 }}>Built with React + Vite</p>
                          <button style={{ background: '#6ee7b7', color: '#000', padding: '10px 26px', border: 'none', borderRadius: 8, fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                            Count: 0
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  {selectMode ? (
                    <div
                      className="absolute inset-0"
                      style={{ zIndex: 5, pointerEvents: previewSrcDoc ? 'none' : 'auto' }}
                    >
                      {[
                        { el: 'Navbar', top: 0, height: 46 },
                        { el: 'Hero Heading', top: 110, height: 44 },
                        { el: 'Subtitle', top: 162, height: 28 },
                        { el: 'Count Button', top: 218, height: 44 },
                      ].map((z) => (
                        <div
                          key={z.el}
                          className={'select-zone absolute left-0 right-0 cursor-crosshair ' + (selectedEl === z.el ? 'picked' : '')}
                          style={{ top: z.top, height: z.height, border: '2px solid transparent' }}
                          onClick={() => setSelectedEl(z.el)}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>

                {apiResult ? (
                  <div className="p-4">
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
                        <>
                          <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                            llm_provider: <span style={{ color: '#6ee7b7' }}>{String(provider)}</span>
                            {' · '}
                            issues: <span style={{ color: issuesCount ? 'rgba(248,113,113,.9)' : 'rgba(255,255,255,.55)' }}>{issuesCount}</span>
                          </div>
                          {pipeline ? (
                            <div className="mono text-[10px] mt-1" style={{ color: 'rgba(255,255,255,.35)' }}>
                              pipeline: <span style={{ color: 'rgba(255,255,255,.55)' }}>{pipeline}</span>
                            </div>
                          ) : null}
                          {requirements.length ? (
                            <div className="mono text-[10px] mt-1" style={{ color: 'rgba(255,255,255,.35)' }}>
                              requirements:{' '}
                              <span style={{ color: 'rgba(255,255,255,.55)' }}>
                                {reqPreview}
                                {requirements.length > 3 ? ` (+${requirements.length - 3} more)` : ''}
                              </span>
                            </div>
                          ) : null}
                        </>
                      )
                    })()}
                    <div className="mono text-xs" style={{ color: 'rgba(255,255,255,.35)' }}>
                      generationId: <span style={{ color: '#6ee7b7' }}>{apiResult.generationId ?? '(unknown)'}</span>
                    </div>
                    {returnedFilePaths.length ? (
                      <div className="mono text-[10px] mt-2" style={{ color: 'rgba(255,255,255,.35)' }}>
                        files: <span style={{ color: 'rgba(255,255,255,.55)' }}>{returnedFilePaths.join(', ')}</span>
                      </div>
                    ) : null}
                    {!previewSrcDoc && sentPrompt.toLowerCase().includes('index.html') ? (
                      <div className="mono text-[10px] mt-2" style={{ color: 'rgba(248,113,113,.8)' }}>
                        Tip: Prompt asked for index.html, but it was not returned. Click “Use HTML/CSS example prompt” and generate again.
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {centerTab === 'code' ? (
              <div className="p-4">
                <div className="flex items-center gap-2 mb-4">
                  <span className="mono text-xs" style={{ color: '#6ee7b7' }}>
                    {activeFileName}
                  </span>
                </div>
                <pre className="rounded-lg overflow-auto" style={{ background: 'rgba(255,255,255,.03)', padding: 16 }}>
                  <code className="mono" style={{ fontSize: 12, lineHeight: 1.75 }}>
                    {activeCode}
                  </code>
                </pre>
              </div>
            ) : null}

            {centerTab === 'terminal' ? (
              <div className="p-4 mono text-xs">
                <div style={{ color: '#6ee7b7', marginBottom: 3 }}>$ npm run dev</div>
                <div style={{ color: 'rgba(255,255,255,.45)', marginBottom: 3 }}>&gt; {projectName}@1.0.0 dev</div>
                <div style={{ color: 'rgba(255,255,255,.45)', marginBottom: 3 }}>&gt; vite</div>
                <div style={{ marginBottom: 3 }}>&nbsp;</div>
                <div style={{ color: '#a78bfa', marginBottom: 3 }}>&nbsp; VITE v5.x&nbsp; ready in 312 ms</div>
                <div style={{ marginBottom: 3 }}>&nbsp;</div>
                <div style={{ color: '#34d399', marginBottom: 3 }}>&nbsp; ➜&nbsp; Local:&nbsp;&nbsp; http://localhost:5173/</div>
                <div style={{ color: '#34d399', marginBottom: 10 }}>&nbsp; ➜&nbsp; Network: http://192.168.1.5:5173/</div>
                <div className="flex items-center gap-2">
                  <span style={{ color: '#6ee7b7' }}>$</span>
                  <div className="blink" style={{ width: 7, height: 14, background: '#6ee7b7' }}></div>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col shrink-0" style={{ width: 250, background: '#0d1117' }}>
          <div className="flex items-center gap-1 px-2" style={{ height: 38, borderBottom: '1px solid rgba(255,255,255,.07)' }}>
            {([
              { id: 'console', label: 'Console' },
              { id: 'logs', label: 'Dashboard' },
              { id: 'component', label: 'Component' },
            ] as const).map((t) => {
              const active = rightTab === t.id
              return (
                <button
                  key={t.id}
                  className={'right-tab px-3 py-1 text-xs font-semibold bg-transparent border-none cursor-pointer rounded-t ' + (active ? '' : 'tab-inactive')}
                  style={{
                    borderBottom: active ? '2px solid #6ee7b7' : '2px solid transparent',
                    color: active ? '#6ee7b7' : 'rgba(255,255,255,.3)',
                  }}
                  onClick={() => setRightTab(t.id)}
                  type="button"
                >
                  {t.label}
                </button>
              )
            })}
          </div>

          <div className="flex-1 overflow-y-auto">
            {rightTab === 'component' ? (
              <div className="p-3">
                <div className="mono uppercase tracking-widest mb-3" style={{ fontSize: 10, color: 'rgba(255,255,255,.3)' }}>
                  Component Tree
                </div>
                <div className="mono text-xs leading-loose">
                  <div style={{ color: '#a78bfa' }}>App</div>
                  <div style={{ color: 'rgba(255,255,255,.45)' }}>&nbsp; └ Navbar</div>
                  <div style={{ color: 'rgba(255,255,255,.45)' }}>&nbsp; └ Hero</div>
                  <div style={{ color: '#6ee7b7' }}>&nbsp;&nbsp;&nbsp;&nbsp;&nbsp; └ button.btn-primary</div>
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
