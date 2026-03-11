from __future__ import annotations

import json as _json
import logging
import re as _re
import time as _time
from typing import Any

from ...schemas import CodeBundle, CodeFile, GenerateRequest
from ..llm_provider import LlmProvider
from ..models import SourcePack
from .design_system_agent import DesignSystemAgent

logger = logging.getLogger(__name__)


class LlmCodegenAgent:
    """Coder model generates files ONE AT A TIME from a plan.

    Each file gets its own LLM call so that:
    - Individual calls are smaller and faster (less likely to timeout)
    - CSS/JS are generated AFTER HTML so they can reference real class names
    - Progress can be tracked per file
    """

    def __init__(self, provider: LlmProvider) -> None:
        self.provider = provider

    @property
    def model(self) -> str:
        return getattr(self.provider, "model", "unknown")

    # ── helpers ──────────────────────────────────────────────────────────

    @staticmethod
    def _clean_code_output(raw: str) -> str:
        """Strip markdown fences and other LLM noise from generated code."""
        text = raw.strip()
        if not text:
            return text
        if text.startswith("```"):
            first_nl = text.find("\n")
            if first_nl != -1:
                text = text[first_nl + 1:]
            if text.rstrip().endswith("```"):
                text = text.rstrip()[:-3].rstrip()
        first_line = text.split("\n", 1)[0].strip().lower()
        if first_line in {"html", "css", "javascript", "js", "htm"} and "\n" in text:
            text = text.split("\n", 1)[1]
        return text.strip()

    @staticmethod
    def _extract_classes(html: str) -> list[str]:
        """Extract unique CSS class names from an HTML string."""
        raw = _re.findall(r'class=["\']([^"\']+)["\']', html)
        classes: set[str] = set()
        for attr in raw:
            for c in attr.split():
                classes.add(c)
        return sorted(classes)

    @staticmethod
    def _fix_html_classes(html: str) -> str:
        """Post-process HTML to fix common class name mismatches from the LLM."""
        # Map of wrong class names → correct class names
        fixes = {
            "hamburger-button": "hamburger",
            "hamburger-menu": "hamburger",
            "menu-toggle": "hamburger",
            "mobile-menu": "hamburger",
            "nav-bar": "nav-links",
            "navbar-links": "nav-links",
            "navigation": "nav-links",
            "main-content": "content",
            "hero-section": "hero",
            "hero-title": "hero__title",
            "hero-subtitle": "hero__subtitle",
            "heroTitle": "hero__title",
            "heroSubtitle": "hero__subtitle",
            "hero-cta": "hero__cta",
            "hero-button": "btn btn--primary hero__cta",
            "cta-button": "btn btn--primary hero__cta",
            "book-class-button": "btn btn--primary hero__cta",
            "card-container": "card-grid",
            "cards-container": "card-grid",
            "service-cards": "card-grid",
            "card-wrapper": "card-grid",
            "features": "card-grid",
            "service-card": "card",
            "feature-card": "card",
            "card-title": "card__title",
            "card-text": "card__text",
            "card-description": "card__text",
            "card-image": "card__image",
            "card-img": "card__image",
            "footer-inner": "footer__inner",
            "footer-content": "footer__inner",
            "footer-links": "footer__inner",
            "footer-columns": "footer-grid",
            "footer-cols": "footer-grid",
            "footer-column": "footer-col",
            "footer-section": "footer-col",
            "copyright": "footer__copy",
            "footer-bottom": "footer__copy",
            "primary-btn": "btn btn--primary",
            "button-primary": "btn btn--primary",
            "secondary-btn": "btn btn--secondary",
            "button-secondary": "btn btn--secondary",
            "tag": "badge",
            "label-tag": "badge",
            "category-tag": "badge",
            "status-badge": "badge",
            "section-title": "section__title",
            "section-heading": "section__title",
            "side-bar": "sidebar",
            "side-nav": "sidebar",
            "navigation-sidebar": "sidebar",
            "top-nav": "navbar",
            "top-bar": "navbar",
            "header-navbar": "navbar",
            "main-app-content": "main-view",
            "app-content": "main-view",
            "dashboard-view": "main-view",
            "view-wrapper": "main-view",
        }
        for wrong, correct in fixes.items():
            # Replace in class="..." attributes only
            html = _re.sub(
                rf'(class="[^"]*)\b{_re.escape(wrong)}\b([^"]*")',
                rf'\1{correct}\2',
                html,
            )
        # Convert broken <img src="#"> to styled <div> placeholders
        html = _re.sub(
            r'<img\s+src=["\']#["\']\s*alt=["\']([^"\']*)["\'][^>]*/?>',
            r'<div class="card__image">\1</div>',
            html,
        )
        html = _re.sub(
            r'<img\s+alt=["\']([^"\']*)["\'][^>]*src=["\']#["\'][^>]*/?>',
            r'<div class="card__image">\1</div>',
            html,
        )
        return html

    # ── per-file generation ──────────────────────────────────────────────

    def _generate_single_file(
        self,
        file_info: dict[str, str],
        plan: dict[str, Any],
        context: str,
        generated_so_far: list[dict[str, str]],
        design_tokens: dict[str, Any] | None = None,
    ) -> str:
        path = file_info["path"]
        desc = file_info["description"]
        ext = path.rsplit(".", 1)[-1].lower() if "." in path else ""
        all_paths = [f["path"] for f in plan.get("files", [])]
        html_paths = [p for p in all_paths if p.endswith(".html")]

        # ── Build lightweight context of already-generated files ──
        gen_ctx = ""
        if generated_so_far:
            if ext == "css":
                all_classes: set[str] = set()
                for gf in generated_so_far:
                    if gf["path"].endswith((".html", ".htm")):
                        all_classes.update(self._extract_classes(gf["content"]))
                if all_classes:
                    gen_ctx = (
                        "\nCSS CLASSES USED IN HTML (you MUST style ALL of these):\n"
                        + ", ".join(f".{c}" for c in sorted(all_classes))
                        + "\n"
                    )
            elif ext == "js":
                gen_ctx = "\nHTML class selectors available: .hamburger, .nav-links, .reveal, .nav-link\n"

        design_ctx = ""
        if design_tokens and ext not in ("css",):
            colors = design_tokens.get("colors", {})
            design_ctx = f"\nDESIGN COLORS: primary={colors.get('primary','#3b82f6')}, bg={colors.get('background','#0f172a')}\n"

        # ── SPEC BLOCK — this is the #1 priority for the LLM ──
        spec_block = context[:4000] if context else "Generic modern website"

        # ── Build nav links HTML for reuse ──
        nav_links_html = "\n".join(
            f'                <a href="{p}" class="nav-link">'
            f'{p.replace(".html","").replace("index","Home").title()}</a>'
            for p in html_paths
        ) if html_paths else ""

        # ── Build Google Fonts link from design tokens ──
        font_link = ""
        if design_tokens:
            typo = design_tokens.get("typography", {})
            families: list[str] = []
            for key in ("fontFamily", "headingFamily"):
                raw_fam = typo.get(key, "")
                # Extract first quoted family name
                m = _re.search(r"'([^']+)'", raw_fam)
                if m and m.group(1).lower() not in ("segoe ui", "system-ui", "sans-serif", "serif", "monospace"):
                    name = m.group(1)
                    if name not in families:
                        families.append(name)
            if families:
                params = "|".join(f.replace(" ", "+") + ":wght@400;600;700;800" for f in families)
                font_link = (
                    '  <link rel="preconnect" href="https://fonts.googleapis.com">\n'
                    '  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>\n'
                    f'  <link href="https://fonts.googleapis.com/css2?family={params}&display=swap" rel="stylesheet">\n'
                )

        # ── File-type specific RULES ──
        # ── Determine Project Type & Layout ──
        project_type = plan.get("_meta", {}).get("project_type", "generic")
        is_app = project_type in ("dashboard", "app")
        is_ecommerce = project_type == "ecommerce"
        is_landing = project_type in ("landing", "portfolio", "generic")

        # ── File-type specific RULES ──
        if ext in ("html", "htm"):
            if is_app:
                skeleton = (
                    "<body class=\"app-layout\">\n"
                    "  <!-- Sidebar Navigation -->\n"
                    "  <aside class=\"sidebar\">\n"
                    "    <div class=\"sidebar__brand\">\n"
                    "      <a href=\"index.html\" class=\"logo\">SITE_NAME</a>\n"
                    "    </div>\n"
                    "    <nav class=\"sidebar__nav\">\n"
                    f"{nav_links_html.replace('class=\"nav-link\"', 'class=\"sidebar__link\"')}\n"
                    "    </nav>\n"
                    "  </aside>\n\n"
                    "  <div class=\"main-container\">\n"
                    "    <header class=\"navbar\">\n"
                    "      <div class=\"navbar__search\"><input type=\"text\" placeholder=\"Search...\" class=\"input-search\"></div>\n"
                    "      <div class=\"navbar__actions\">\n"
                    "        <button class=\"btn-icon\">🔔</button>\n"
                    "        <div class=\"user-profile\">JD</div>\n"
                    "        <button class=\"hamburger text-2xl\">&#9776;</button>\n"
                    "      </div>\n"
                    "    </header>\n\n"
                    "    <main class=\"main-view\">\n"
                    "      <div class=\"view-content\">\n"
                    "         <!-- Section-based content here -->\n"
                    "      </div>\n"
                    "    </main>\n"
                    "  </div>\n"
                )
            elif is_ecommerce:
                skeleton = (
                    "<body class=\"ecommerce-layout\">\n"
                    "  <header class=\"navbar\">\n"
                    "    <div class=\"navbar__inner content\">\n"
                    "      <a href=\"index.html\" class=\"logo\">SHOP_NAME</a>\n"
                    "      <nav class=\"nav-links\">\n"
                    f"{nav_links_html}\n"
                    "      </nav>\n"
                    "      <div class=\"navbar__utility\">\n"
                    "        <button class=\"btn-icon\">🔍</button>\n"
                    "        <button class=\"btn-icon cart-trigger\">🛒 <span class=\"cart-count\">0</span></button>\n"
                    "        <button class=\"hamburger text-2xl\">&#9776;</button>\n"
                    "      </div>\n"
                    "    </div>\n"
                    "  </header>\n\n"
                    "  <main class=\"main-view\">\n"
                    "     <!-- Section-based product content here -->\n"
                    "  </main>\n"
                )
            else:
                skeleton = (
                    "<body class=\"marketing-layout\">\n"
                    "  <header class=\"navbar\">\n"
                    "    <div class=\"navbar__inner content\">\n"
                    "      <a href=\"index.html\" class=\"logo\">SITE_NAME</a>\n"
                    "      <nav class=\"nav-links\">\n"
                    f"{nav_links_html}\n"
                    "      </nav>\n"
                    "      <button class=\"hamburger text-2xl\">&#9776;</button>\n"
                    "    </div>\n"
                    "  </header>\n\n"
                    "  <main class=\"main-view\">\n"
                    "     <!-- Section-based content here -->\n"
                    "  </main>\n"
                    "  <footer class=\"footer\">\n"
                    "     <!-- Footer content here -->\n"
                    "  </footer>\n"
                )

            type_rules = (
                f"MANDATORY ARCHITECTURAL STRUCTURE ({project_type.upper()} Pattern):\n\n"
                "```\n"
                "<!doctype html>\n"
                "<html lang=\"en\">\n"
                "<head>\n"
                "  <meta charset=\"UTF-8\">\n"
                "  <meta name=\"viewport\" content=\"width=device-width,initial-scale=1.0\">\n"
                f"  <title>{plan.get('summary','Page')[:50]}</title>\n"
                + (font_link if font_link else "")
                + "  <link rel=\"stylesheet\" href=\"styles.css\">\n"
                "</head>\n"
                + skeleton
                + ("  <script src=\"script.js\" defer></script>\n" if "script.js" in all_paths else "")
                + "</body>\n"
                "</html>\n"
                "```\n\n"
                "RULES:\n"
                "- Content must be premium, professional, and detailed (Claude/v0 style).\n"
                "- EVERY section must have `class=\"reveal\"`.\n"
                "- NO dummy images — use `<div class=\"card__image\">unique descriptive text</div>`.\n"
                "- Sidebar links must have `class=\"sidebar__link\"` (if app layout).\n"
            )
        elif ext == "css":
            css_vars = DesignSystemAgent.tokens_to_css_vars(design_tokens) if design_tokens else ""

            type_rules = (
                f"Generate ELITE CSS for a {project_type.upper()} layout.\n"
                + (f"START with this exact :root block:\n{css_vars}\n\n" if css_vars else "")
                + "IMPLEMENT THESE LAYOUTS:\n"
                + ("1. .app-layout { display:flex; min-height:100vh; background:var(--color-background) }\n" if is_app else "1. .marketing-layout, .ecommerce-layout { min-height:100vh; background:var(--color-background) }\n")
                + ("2. .sidebar { width:var(--layout-sidebarWidth, 260px); height:100vh; position:sticky; top:0; background:var(--color-surface); border-right:1px solid var(--color-border) }\n" if is_app else "2. .navbar { height:var(--layout-navbarHeight, 72px); position:sticky; top:0; z-index:100; background:rgba(var(--color-background-rgb),0.8); backdrop-filter:blur(10px); border-bottom:1px solid var(--color-border) }\n")
                + ("3. .navbar__inner { display:flex; align-items:center; justify-content:space-between; height:100% }\n" if not is_app else "3. .navbar { display:flex; align-items:center; justify-content:space-between; height:72px; padding:0 24px; border-bottom:1px solid var(--color-border) }\n")
                + "4. .navbar__utility { display:flex; align-items:center; gap:16px }\n"
                + "5. .cart-trigger { position:relative; display:flex; align-items:center }\n"
                + "6. .cart-count { position:absolute; top:-8px; right:-8px; background:var(--color-primary); color:white; font-size:10px; padding:2px 6px; border-radius:10px; font-weight:bold }\n"
                + "7. .reveal { transition: all 0.6s cubic-bezier(0.2, 0.8, 0.2, 1); opacity:0; transform:translateY(30px) }\n"
                + "8. .revealed { opacity:1; transform:translateY(0) }\n"
                "9. .card { background:var(--color-surface); border:1px solid var(--color-border); transition:all 0.4s ease }\n"
                "10. .card:hover { transform:translateY(-8px); border-color:var(--color-primary); box-shadow:var(--effect-shadowLarge) }\n"
                "7. Responsive: Mobile (<768px) must feature a collapsed sidebar/nav with hamburger toggle.\n"
            )
        elif ext == "js":
            type_rules = (
                "Mission-critical ES6+ JS, focused on performance and interaction.\n"
                "1. Initialization: document.body.classList.add('js-ready') on DOMContentLoad.\n"
                f"2. {('Sidebar' if is_app else 'Mobile Nav')}: Multi-state toggle (.open) for hamburger button.\n"
                "3. Advanced Intersections: Detailed IntersectionObserver for '.reveal' adding '.revealed'.\n"
                "4. Active State: Intelligent path matching for navigation link highlighting.\n"
                "5. Scroll effects: Sticky navbar thresholding and section parallax where applicable.\n"
            )
        else:
            type_rules = f"Generate complete content for this {ext} file.\n"

        sys_msg = (
            f"You are an expert frontend developer. Output ONLY raw code for '{path}'.\n"
            "No markdown fences, no explanation. Start directly with the first line of code.\n"
        )

        user_msg = (
            f"=== USER SPEC (FOLLOW THIS) ===\n"
            f"{spec_block}\n\n"
            f"=== TASK ===\n"
            f"FILE: {path}\n"
            f"DESCRIPTION: {desc}\n"
            f"PROJECT: {plan.get('summary', '')}\n"
            f"ALL PAGES: {', '.join(all_paths)}\n"
            f"REQUIREMENTS: {'; '.join(str(r)[:80] for r in plan.get('requirements', [])[:8])}\n\n"
            f"{type_rules}\n"
            f"{design_ctx}"
            f"{gen_ctx}"
        )

        raw = self.provider.chat(sys_msg, user_msg)
        content = self._clean_code_output(raw)

        # Post-process HTML to fix class name mismatches
        if ext in ("html", "htm"):
            content = self._fix_html_classes(content)

        # Sanity check: detect degenerate repetitive output from small models
        if ext == "js" and len(content) > 5000:
            # If JS is over 5KB it's likely hallucinated — use fallback
            logger.warning("JS output suspiciously large (%d chars), using fallback", len(content))
            return _FALLBACK_JS

        return content

    # ── main entry point ─────────────────────────────────────────────────

    def generate(
        self,
        req: GenerateRequest,
        pack: SourcePack,
        plan: dict[str, Any],
        design_tokens: dict[str, Any] | None = None,
    ) -> CodeBundle:
        context_chunks = [i.content for i in pack.items if i.kind == "context"]
        context = "\n\n".join(context_chunks).strip()
        logger.info("LlmCodegenAgent: context has %d chunks, %d chars, preview: %.200s",
                    len(context_chunks), len(context), context[:200])

        plan_files = plan.get("files", [])
        if not plan_files:
            raise ValueError("Plan has no files to generate")

        # Order: HTML first → CSS (can reference HTML classes) → JS → rest
        html_files = [f for f in plan_files if str(f.get("path", "")).endswith((".html", ".htm"))]
        css_files = [f for f in plan_files if str(f.get("path", "")).endswith(".css")]
        js_files = [f for f in plan_files if str(f.get("path", "")).endswith(".js")]
        other = [f for f in plan_files if f not in html_files and f not in css_files and f not in js_files]
        ordered = html_files + css_files + js_files + other

        generated: list[dict[str, str]] = []
        errors: list[str] = []

        # Pre-build the deterministic CSS custom properties block
        css_vars_block = ""
        if design_tokens:
            css_vars_block = DesignSystemAgent.tokens_to_css_vars(design_tokens)

        for idx, file_info in enumerate(ordered, 1):
            path = file_info.get("path", "unknown")
            logger.info("LlmCodegenAgent: generating %s (%d/%d)", path, idx, len(ordered))
            # Small delay between calls to stay within rate-limit windows
            if idx > 1:
                _time.sleep(4)
            max_retries = 4
            for attempt in range(max_retries + 1):
                try:
                    content = self._generate_single_file(file_info, plan, context, generated, design_tokens)
                    if not content.strip():
                        raise ValueError("Empty output from coder model")

                    # Deterministic CSS injection: ensure :root vars are always present
                    if path.endswith(".css") and css_vars_block:
                        if ":root" not in content[:500]:
                            content = css_vars_block + "\n\n" + content

                    generated.append({"path": path, "content": content})
                    logger.info("LlmCodegenAgent: %s OK (%d chars)", path, len(content))
                    break
                except Exception as e:  # noqa: BLE001
                    is_rate_limit = "429" in str(e)
                    if is_rate_limit and attempt < max_retries:
                        wait = 30 * (attempt + 1)  # 30s, 60s, 90s, 120s
                        logger.warning(
                            "Rate limit hit for %s, retrying in %ds (attempt %d/%d)",
                            path, wait, attempt + 1, max_retries,
                        )
                        _time.sleep(wait)
                        continue
                    err_msg = f"{path}: {type(e).__name__}: {e}"
                    errors.append(err_msg)
                    logger.exception("LlmCodegenAgent: failed to generate %s", path)
                    if path.endswith((".html", ".htm")):
                        generated.append({
                            "path": path,
                            "content": (
                                "<!doctype html><html lang='en'><head><meta charset='UTF-8'>"
                                "<meta name='viewport' content='width=device-width,initial-scale=1.0'>"
                                f"<title>Error</title><link rel='stylesheet' href='styles.css'></head>"
                                f"<body><main style='padding:2rem'>"
                                f"<h1>Failed to generate {path}</h1>"
                                f"<p>Error: {type(e).__name__} — check server logs for details.</p>"
                                f"</main></body></html>"
                            ),
                        })
                    elif path.endswith(".css"):
                        # Use the design tokens CSS as fallback instead of a stub
                        generated.append({
                            "path": path,
                            "content": css_vars_block + "\n" + _FALLBACK_CSS if css_vars_block else _FALLBACK_CSS,
                        })
                    else:
                        generated.append({"path": path, "content": f"/* Generation failed: {type(e).__name__} */"})
                    break

        if not any(g["content"].strip() and "Generation failed" not in g["content"] for g in generated):
            raise ValueError("All files failed to generate: " + "; ".join(errors))

        return CodeBundle(files=[CodeFile(path=f["path"], content=f["content"]) for f in generated])


# ── Fallback CSS that at least makes the page look decent ────────────────
_FALLBACK_CSS = """
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
html { scroll-behavior: smooth; }
::selection { background: var(--color-primary, #3b82f6); color: #fff; }
ul { list-style: none; }
a { color: inherit; text-decoration: none; }
img { max-width: 100%; display: block; }
body { font-family: var(--typo-fontFamily, 'Inter', system-ui, sans-serif); font-size: var(--typo-fontSizeBase, 16px); line-height: var(--typo-lineHeight, 1.6); background: var(--color-background, #0f172a); color: var(--color-text, #f1f5f9); }
h1, h2, h3 { font-family: var(--typo-headingFamily, inherit); font-weight: var(--typo-headingWeight, 700); }
.header nav { display: flex; align-items: center; justify-content: space-between; padding: 0 24px; height: 64px; position: sticky; top: 0; z-index: 100; background: var(--color-surface, rgba(15,23,42,0.95)); backdrop-filter: blur(12px); border-bottom: 1px solid var(--color-border, rgba(255,255,255,0.1)); }
.logo { color: var(--color-primary, #3b82f6); font-weight: 800; font-size: 1.35rem; text-decoration: none; letter-spacing: -0.02em; }
.nav-links { display: flex; gap: 1.5rem; list-style: none; align-items: center; }
.nav-link { color: var(--color-textMuted, #94a3b8); text-decoration: none; font-weight: 500; transition: color 0.2s; position: relative; }
.nav-link:hover, .nav-link.active { color: var(--color-primary, #3b82f6); }
.nav-link::after { content: ''; position: absolute; bottom: -4px; left: 0; width: 0; height: 2px; background: var(--color-primary, #3b82f6); transition: width 0.3s; }
.nav-link:hover::after { width: 100%; }
.hamburger { display: none; background: none; border: none; color: var(--color-text, #f1f5f9); font-size: 1.5rem; cursor: pointer; }
.content { max-width: 1100px; margin: 0 auto; padding: 2rem 24px; }
.hero { position: relative; padding: 6rem 2rem; text-align: center; background: var(--color-gradient, linear-gradient(135deg, #3b82f6, #8b5cf6)); border-radius: var(--effect-borderRadiusLarge, 20px); margin-bottom: 3rem; color: #fff; overflow: hidden; }
.hero::before { content: ''; position: absolute; top: -50%; left: -50%; width: 200%; height: 200%; background: radial-gradient(circle at 30% 50%, rgba(255,255,255,0.08) 0%, transparent 50%); pointer-events: none; }
.hero__title { font-size: clamp(2.25rem,5vw,3.75rem); font-weight: 800; color: #fff; margin-bottom: .75rem; font-family: var(--typo-headingFamily, inherit); letter-spacing: -0.03em; line-height: 1.1; }
.hero__subtitle { font-size: 1.2rem; color: rgba(255,255,255,0.8); max-width: 600px; margin: .75rem auto 0; line-height: 1.6; }
.hero__cta { display: inline-block; margin-top: 2rem; }
.section { padding: 4rem 0; }
.section:nth-child(even) { background: var(--color-surface, #1e293b); border-radius: var(--effect-borderRadiusLarge, 20px); padding: 4rem 2rem; margin: 2rem 0; }
.section__title { font-size: var(--typo-h2Size, 1.875rem); font-weight: 700; margin-bottom: .5rem; color: var(--color-text, #f1f5f9); letter-spacing: -0.02em; }
.section__title + p { color: var(--color-textMuted, #94a3b8); margin-bottom: 2rem; max-width: 600px; }
.card-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1.5rem; }
.card { background: var(--color-surface, #1e293b); border: 1px solid var(--color-border, rgba(255,255,255,0.1)); border-radius: var(--effect-borderRadius, 12px); padding: 1.5rem; overflow: hidden; transition: transform 0.3s ease, box-shadow 0.3s ease, border-color 0.3s ease; }
.card:hover { transform: translateY(-6px); box-shadow: 0 20px 40px rgba(0,0,0,0.2); border-color: var(--color-primary, #3b82f6); }
.card__image { width: 100%; aspect-ratio: 16/9; border-radius: var(--effect-borderRadiusSmall, 8px); margin-bottom: 1rem; background: linear-gradient(135deg, var(--color-surface, #1e293b), var(--color-surfaceHover, #334155)); display: flex; align-items: center; justify-content: center; color: var(--color-textMuted, #94a3b8); font-size: .85rem; }
.card__title { font-size: 1.25rem; font-weight: 600; margin-bottom: .5rem; color: var(--color-text, #f1f5f9); }
.card__text { color: var(--color-textMuted, #94a3b8); line-height: 1.6; font-size: .95rem; }
.badge { display: inline-block; padding: .25rem .75rem; border-radius: 9999px; font-size: .75rem; font-weight: 600; background: var(--color-primary, #3b82f6); color: #fff; letter-spacing: .02em; text-transform: uppercase; }
.btn { display: inline-flex; align-items: center; gap: .5rem; padding: 0.75rem 1.75rem; border-radius: 9999px; font-weight: 600; font-size: .95rem; text-decoration: none; cursor: pointer; transition: all 0.25s ease; border: none; }
.btn--primary { background: var(--color-primary, #3b82f6); color: #fff; box-shadow: 0 4px 15px rgba(59,130,246,0.3); }
.btn--primary:hover { transform: translateY(-2px); box-shadow: 0 8px 25px rgba(59,130,246,0.4); filter: brightness(1.1); }
.btn--secondary { background: transparent; color: var(--color-text, #f1f5f9); border: 1px solid var(--color-border, rgba(255,255,255,0.2)); }
.btn--secondary:hover { border-color: var(--color-primary, #3b82f6); color: var(--color-primary, #3b82f6); }
.form-group { margin-bottom: 1.25rem; }
.form-group label { display: block; margin-bottom: 0.375rem; font-weight: 500; }
.form-group input, .form-group textarea, .form-group select { width: 100%; padding: 0.75rem 1rem; border: 1px solid var(--color-border, rgba(255,255,255,0.15)); border-radius: 8px; background: var(--color-surface, #1e293b); color: var(--color-text, #f1f5f9); font-size: 1rem; transition: border 0.2s, box-shadow 0.2s; }
.form-group input:focus, .form-group textarea:focus, .form-group select:focus { outline: none; border-color: var(--color-primary, #3b82f6); box-shadow: 0 0 0 3px rgba(59,130,246,0.15); }
.footer { background: var(--color-surface, #1e293b); border-top: 1px solid var(--color-border, rgba(255,255,255,0.1)); padding: 3rem 24px 1.5rem; margin-top: 4rem; }
.footer__inner { max-width: 1100px; margin: 0 auto; }
.footer-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 2rem; margin-bottom: 2rem; }
.footer-col h4 { font-size: 1rem; font-weight: 600; margin-bottom: 1rem; color: var(--color-text, #f1f5f9); }
.footer-col p, .footer-col li, .footer-col a { font-size: .9rem; color: var(--color-textMuted, #94a3b8); line-height: 1.8; transition: color 0.2s; }
.footer-col a:hover { color: var(--color-primary, #3b82f6); }
.footer__copy { text-align: center; padding-top: 1.5rem; border-top: 1px solid var(--color-border, rgba(255,255,255,0.06)); font-size: .85rem; color: var(--color-textMuted, #94a3b8); }
.reveal { transition: opacity 0.6s ease, transform 0.6s ease; }
body.js-ready .reveal { opacity: 0; transform: translateY(30px); }
body.js-ready .reveal.revealed { opacity: 1; transform: translateY(0); }
@media (max-width: 768px) {
  .hamburger { display: block; color: var(--color-text, #f1f5f9); }
  .nav-links { display: none; position: absolute; top: 64px; left: 0; right: 0; background: var(--color-surface, rgba(15,23,42,0.98)); flex-direction: column; padding: 1rem; border-bottom: 1px solid var(--color-border, rgba(255,255,255,0.1)); }
  .nav-links.open { display: flex; }
  .card-grid { grid-template-columns: 1fr; }
  .hero { padding: 3rem 1.5rem; }
  .footer-grid { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 480px) {
  .footer-grid { grid-template-columns: 1fr; }
}
"""

_FALLBACK_JS = """\
document.addEventListener('DOMContentLoaded', () => {
  // Enable reveal animations only when JS is available
  document.body.classList.add('js-ready');

  // Hamburger menu toggle
  const hamburger = document.querySelector('.hamburger');
  const navLinks = document.querySelector('.nav-links');
  if (hamburger && navLinks) {
    hamburger.addEventListener('click', () => navLinks.classList.toggle('open'));
  }

  // Scroll reveal with IntersectionObserver
  const observer = new IntersectionObserver(entries => {
    entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('revealed'); observer.unobserve(e.target); } });
  }, { threshold: 0.1 });
  document.querySelectorAll('.reveal').forEach(el => observer.observe(el));

  // Active nav link highlighting
  const current = window.location.pathname.split('/').pop() || 'index.html';
  document.querySelectorAll('.nav-link').forEach(link => {
    if (link.getAttribute('href') === current) link.classList.add('active');
  });

  // Smooth scroll for anchor links
  document.querySelectorAll('a[href^="#"]').forEach(a => {
    a.addEventListener('click', e => {
      e.preventDefault();
      const target = document.querySelector(a.getAttribute('href'));
      if (target) target.scrollIntoView({ behavior: 'smooth' });
    });
  });

  // Sticky header shadow on scroll
  const header = document.querySelector('.header');
  if (header) {
    window.addEventListener('scroll', () => {
      header.style.boxShadow = window.scrollY > 10 ? '0 4px 20px rgba(0,0,0,0.15)' : 'none';
    }, { passive: true });
  }
});
"""
