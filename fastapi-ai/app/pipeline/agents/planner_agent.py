from __future__ import annotations

import logging
from typing import Any

from ...schemas import GenerateRequest
from ..llm_provider import LlmProvider
from ..models import SourcePack

logger = logging.getLogger(__name__)


class PlannerAgent:
    """Small/fast model creates a project plan listing all files to generate."""

    def __init__(self, provider: LlmProvider) -> None:
        self.provider = provider

    @property
    def model(self) -> str:
        return getattr(self.provider, "model", "unknown")

    def plan(self, req: GenerateRequest, pack: SourcePack) -> dict[str, Any]:
        context_chunks = [i.content for i in pack.items if i.kind == "context"]
        context = "\n\n".join(context_chunks).strip()
        logger.info("PlannerAgent: %d context chunks, %d total chars, preview: %.200s",
                    len(context_chunks), len(context), context[:200])
        if not context:
            raise ValueError("No context available for planner")

        sys_msg = (
            "You are a web project architect. "
            "Return ONLY valid JSON. No markdown, no comments, no extra text."
        )
        user_msg = (
            "Analyze the user's requirements and create a project plan listing all pages and files needed.\n\n"
            "RULES:\n"
            "- List EVERY page the user needs. Each page = one HTML file.\n"
            "- ALWAYS include index.html as the home page, styles.css for styling, and script.js for interactivity.\n"
            "- Maximum 10 files total.\n"
            "- Each file description must be detailed (2-3 sentences with specific sections/components).\n"
            "- Extract style preferences (colors, fonts, dark/light mode) into requirements.\n\n"
            "OUTPUT FORMAT (JSON):\n"
            "{\n"
            '  "summary": "Project description",\n'
            '  "language": "en",\n'
            '  "needsJs": true,\n'
            '  "pageCount": 4,\n'
            '  "requirements": ["responsive navbar", "dark background #0f172a", "blue accent #3b82f6", ...],\n'
            '  "files": [\n'
            '    {"path": "index.html", "description": "Home page with hero section, feature cards, and footer"},\n'
            '    {"path": "styles.css", "description": "Dark theme CSS with blue accents, responsive grid layout"},\n'
            '    {"path": "script.js", "description": "Mobile menu toggle, scroll animations, form validation"}\n'
            "  ]\n"
            "}\n\n"
            f"generationId: {req.generationId}\n\n"
            "USER SPEC:\n"
            f"{context}\n"
        )

        plan = self.provider.chat_json(sys_msg, user_msg)

        # Normalize files list
        if not isinstance(plan.get("files"), list) or not plan["files"]:
            plan["files"] = [
                {"path": "index.html", "description": "Main page"},
                {"path": "styles.css", "description": "Stylesheet"},
            ]

        clean_files: list[dict[str, str]] = []
        seen_paths: set[str] = set()
        for f in plan["files"]:
            if not isinstance(f, dict):
                continue
            path = str(f.get("path") or "").strip()
            if not path or path in seen_paths:
                continue
            path = path.split("/")[-1]
            seen_paths.add(path)
            clean_files.append({
                "path": path,
                "description": str(f.get("description") or path)[:200],
            })
        if not clean_files:
            clean_files = [
                {"path": "index.html", "description": "Main page"},
                {"path": "styles.css", "description": "Stylesheet"},
            ]
        if not any(f["path"] == "styles.css" for f in clean_files):
            clean_files.append({"path": "styles.css", "description": "Responsive stylesheet"})
        if not any(f["path"] == "script.js" for f in clean_files):
            clean_files.append({"path": "script.js", "description": "Hamburger menu, scroll reveal, active nav, smooth scroll"})
        idx_idx = next((i for i, f in enumerate(clean_files) if f["path"] == "index.html"), -1)
        if idx_idx > 0:
            clean_files.insert(0, clean_files.pop(idx_idx))
        plan["files"] = clean_files[:10]

        plan.setdefault("summary", "Web project")
        plan.setdefault("language", "en")
        if not isinstance(plan.get("requirements"), list):
            plan["requirements"] = []

        return plan
