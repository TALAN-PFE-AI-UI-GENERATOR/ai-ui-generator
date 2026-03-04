from __future__ import annotations

import os
import time
from dataclasses import dataclass
from typing import Any, Literal

from ..schemas import AiReport, CodeBundle, CodeFile, GenerateRequest, GenerateResponse


@dataclass(frozen=True)
class SourceItem:
    kind: Literal["prompt", "file_ref"]
    content: str
    meta: dict[str, Any]


@dataclass(frozen=True)
class SourcePack:
    items: list[SourceItem]


class OcrAgent:
    def run(self, pack: SourcePack) -> SourcePack:
        # MVP: no OCR yet (no extra deps). Keep as extension point.
        return pack


class DocExtractAgent:
    def run(self, pack: SourcePack) -> SourcePack:
        # MVP: no extraction yet (no extra deps). Keep as extension point.
        return pack


class SpecBuilderAgent:
    def build(self, req: GenerateRequest, pack: SourcePack) -> dict[str, Any]:
        # Deterministic UI spec (no LLM) to keep MVP runnable.
        prompt_excerpt = (req.prompt or "")[:200]
        return {
            "meta": {
                "generationId": req.generationId,
                "mode": req.mode,
                "agentPipeline": "deterministic-mvp",
            },
            "page": {
                "title": "AI UI Generator",
                "components": [
                    {"type": "h1", "text": "Generate UI from a prompt"},
                    {"type": "p", "text": f"GenerationId: {req.generationId}"},
                    {"type": "p", "text": f"Prompt excerpt: {prompt_excerpt}"},
                ],
            },
        }


class ValidatorAgent:
    def validate(self, ui_spec: dict[str, Any]) -> None:
        # Minimal guardrails (schema-lite) for MVP.
        if not isinstance(ui_spec, dict):
            raise ValueError("uiSpec doit être un objet")
        page = ui_spec.get("page")
        if not isinstance(page, dict):
            raise ValueError("uiSpec.page manquant")
        title = page.get("title")
        if not isinstance(title, str) or not title.strip():
            raise ValueError("uiSpec.page.title manquant")
        comps = page.get("components")
        if not isinstance(comps, list) or len(comps) == 0:
            raise ValueError("uiSpec.page.components vide")


class HtmlCssCodegenAgent:
    def generate(self, req: GenerateRequest, ui_spec: dict[str, Any], pack: SourcePack) -> CodeBundle:
        title = "AI UI Generator - MVP"
        try:
            title = str(ui_spec.get("page", {}).get("title") or title)
        except Exception:
            pass

        prompt_excerpt = (req.prompt or "").replace("\n", " ")[:160]

        html = (
            "<!doctype html>\n"
            "<html lang=\"fr\">\n"
            "  <head>\n"
            "    <meta charset=\"UTF-8\" />\n"
            "    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />\n"
            f"    <title>{title}</title>\n"
            "    <link rel=\"stylesheet\" href=\"styles.css\" />\n"
            "  </head>\n"
            "  <body>\n"
            "    <header class=\"topbar\">\n"
            "      <div class=\"brand\">AI UI Generator</div>\n"
            "      <nav class=\"nav\">\n"
            "        <a href=\"#features\">Features</a>\n"
            "        <a href=\"#about\">About</a>\n"
            "      </nav>\n"
            "    </header>\n"
            "\n"
            "    <main class=\"container\">\n"
            "      <section class=\"hero\">\n"
            "        <h1>Generate UI from a prompt</h1>\n"
            f"        <p class=\"muted\">GenerationId: {req.generationId}</p>\n"
            "        <p>\n"
            "          Ceci est une sortie HTML/CSS (MVP). Le pipeline multi-agents peut être branché à un LLM plus tard.\n"
            "        </p>\n"
            "        <a class=\"btn\" href=\"#features\">See features</a>\n"
            "      </section>\n"
            "\n"
            "      <section id=\"features\" class=\"grid\">\n"
            "        <article class=\"card\"><h3>Prompt</h3><p>Décris ton UI en langage naturel.</p></article>\n"
            "        <article class=\"card\"><h3>Generate</h3><p>Produit des fichiers HTML/CSS automatiquement.</p></article>\n"
            "        <article class=\"card\"><h3>Trace</h3><p>Garde audit + historique de versions.</p></article>\n"
            "      </section>\n"
            "\n"
            "      <section id=\"about\" class=\"about\">\n"
            "        <h2>About</h2>\n"
            f"        <p class=\"muted\">Prompt excerpt: {prompt_excerpt}</p>\n"
            "      </section>\n"
            "    </main>\n"
            "\n"
            "    <footer class=\"footer\">MVP • HTML/CSS only</footer>\n"
            "  </body>\n"
            "</html>\n"
        )

        css = (
            ":root{--bg:#0b1020;--surface:#121a33;--text:#e5e7eb;--muted:#9ca3af;--accent:#6ee7b7;}\n"
            "*{box-sizing:border-box;}\n"
            "body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;background:var(--bg);color:var(--text);}\n"
            "a{color:inherit;text-decoration:none;}\n"
            ".topbar{position:sticky;top:0;display:flex;align-items:center;justify-content:space-between;padding:14px 18px;background:rgba(18,26,51,.9);backdrop-filter:blur(8px);border-bottom:1px solid rgba(255,255,255,.08);}\n"
            ".brand{font-weight:800;letter-spacing:.3px;}\n"
            ".nav{display:flex;gap:14px;color:var(--muted);font-size:14px;}\n"
            ".container{max-width:980px;margin:0 auto;padding:26px 18px 48px;}\n"
            ".hero{padding:18px 0 10px;}\n"
            ".hero h1{margin:0 0 8px;font-size:34px;line-height:1.1;}\n"
            ".muted{color:var(--muted);}\n"
            ".btn{display:inline-block;margin-top:10px;padding:10px 14px;border-radius:10px;background:var(--accent);color:#05120c;font-weight:800;}\n"
            ".grid{margin-top:18px;display:grid;grid-template-columns:repeat(3,1fr);gap:12px;}\n"
            ".card{background:var(--surface);border:1px solid rgba(255,255,255,.08);border-radius:14px;padding:14px;}\n"
            ".card h3{margin:0 0 6px;font-size:16px;}\n"
            ".about{margin-top:18px;background:rgba(255,255,255,.03);border:1px solid rgba(255,255,255,.06);border-radius:14px;padding:14px;}\n"
            ".footer{padding:18px;text-align:center;color:var(--muted);border-top:1px solid rgba(255,255,255,.08);}\n"
            "@media (max-width:860px){.grid{grid-template-columns:1fr;}.hero h1{font-size:28px;}}\n"
        )

        return CodeBundle(files=[CodeFile(path="index.html", content=html), CodeFile(path="styles.css", content=css)])


class ReactCodegenAgent:
    def generate(self, req: GenerateRequest, ui_spec: dict[str, Any], pack: SourcePack) -> CodeBundle:
        # Placeholder for later.
        return CodeBundle(
            files=[
                CodeFile(
                    path="src/App.tsx",
                    content=(
                        "export default function App() {\n"
                        "  return (\n"
                        "    <main style={{ padding: 24 }}>\n"
                        "      <h1>Hello from generated code</h1>\n"
                        f"      <p>GenerationId: {req.generationId}</p>\n"
                        "    </main>\n"
                        "  );\n"
                        "}\n"
                    ),
                )
            ]
        )


class Orchestrator:
    """Agent 0 — orchestrateur (déterministe)."""

    def __init__(self) -> None:
        self.ocr = OcrAgent()
        self.doc = DocExtractAgent()
        self.spec = SpecBuilderAgent()
        self.validator = ValidatorAgent()
        self.codegen_html = HtmlCssCodegenAgent()
        self.codegen_react = ReactCodegenAgent()

    def _output_target(self) -> Literal["htmlcss", "react", "auto"]:
        # Auto by default: still prefers HTML/CSS unless the prompt explicitly asks for a framework.
        return os.getenv("AI_OUTPUT_TARGET", "auto").strip().lower()  # type: ignore[return-value]

    def _prompt_framework(self, prompt: str) -> str | None:
        # We deliberately keep this simple & deterministic.
        # Frontend sends a line like: "Framework: React" or "Framework: HTML/CSS".
        for raw_line in (prompt or "").splitlines():
            line = raw_line.strip()
            if not line:
                continue
            if line.lower().startswith("framework:"):
                return line.split(":", 1)[1].strip()
        return None

    def _decide_target(self, prompt: str) -> Literal["htmlcss", "react"]:
        fw = self._prompt_framework(prompt or "")
        if fw:
            fwl = fw.lower()
            if "html" in fwl:
                return "htmlcss"
            # For now, any non-HTML selection maps to the React generator.
            return "react"
        # Default remains HTML/CSS for the MVP.
        return "htmlcss"

    def _wants_html_css(self, prompt: str) -> bool:
        pl = (prompt or "").lower()
        return ("index.html" in pl) or ("styles.css" in pl) or ("html" in pl and "css" in pl)

    def run(self, req: GenerateRequest) -> GenerateResponse:
        t0 = time.perf_counter()
        durations: dict[str, Any] = {}
        retries = 0

        pack = SourcePack(items=[SourceItem(kind="prompt", content=req.prompt or "", meta={})])
        for fr in req.fileRefs or []:
            pack.items.append(
                SourceItem(
                    kind="file_ref",
                    content=fr.originalName or fr.minioPath or "(file)",
                    meta={
                        "minioPath": fr.minioPath,
                        "mimeType": fr.mimeType,
                        "sha256": fr.sha256,
                        "sizeBytes": fr.sizeBytes,
                    },
                )
            )

        t1 = time.perf_counter()
        pack = self.ocr.run(pack)
        pack = self.doc.run(pack)
        durations["extract_ms"] = int((time.perf_counter() - t1) * 1000)

        # Spec
        if req.mode == "codegen_only" and req.uiSpec is not None:
            ui_spec = req.uiSpec
        else:
            t2 = time.perf_counter()
            ui_spec = self.spec.build(req, pack)
            durations["spec_ms"] = int((time.perf_counter() - t2) * 1000)

        # Validate with retry (up to 3). For MVP, spec is deterministic and should validate.
        t3 = time.perf_counter()
        last_err: str | None = None
        for attempt in range(3):
            try:
                self.validator.validate(ui_spec)
                last_err = None
                break
            except Exception as e:  # noqa: BLE001
                retries += 1
                last_err = str(e)
                # Rebuild spec deterministically (same output) — placeholder for LLM retry later.
                ui_spec = self.spec.build(req, pack)
        durations["validate_ms"] = int((time.perf_counter() - t3) * 1000)

        # Codegen
        t4 = time.perf_counter()
        target = self._output_target()
        if target == "react":
            code = self.codegen_react.generate(req, ui_spec, pack)
        elif target == "auto":
            decided = self._decide_target(req.prompt)
            code = (
                self.codegen_html.generate(req, ui_spec, pack)
                if decided == "htmlcss"
                else self.codegen_react.generate(req, ui_spec, pack)
            )
        else:
            # htmlcss default
            code = self.codegen_html.generate(req, ui_spec, pack)
        durations["codegen_ms"] = int((time.perf_counter() - t4) * 1000)

        durations["total_ms"] = int((time.perf_counter() - t0) * 1000)

        sources_used = ["prompt"] + (["files"] if req.fileRefs else [])
        report = AiReport(
            score=80 if last_err is None else 60,
            issues=([{"type": "validation", "message": last_err}] if last_err else []),
            sources_used=sources_used,
            llm_provider="none",
            durations=durations,
            retries_count=retries,
        )

        return GenerateResponse(uiSpec=ui_spec, codeBundle=code, aiReport=report)
