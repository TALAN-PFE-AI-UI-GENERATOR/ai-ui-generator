from __future__ import annotations

import json
import logging
from typing import Any

from ..llm_provider import LlmProvider

logger = logging.getLogger(__name__)


class DesignSystemAgent:
    """Generates a comprehensive design token system ensuring visual consistency and beauty."""

    def __init__(self, provider: LlmProvider) -> None:
        self.provider = provider

    @property
    def model(self) -> str:
        return getattr(self.provider, "model", "unknown")

    def generate(self, plan: dict[str, Any], context: str) -> dict[str, Any]:
        sys_msg = (
            "You are an elite UI/UX designer. "
            "Return ONLY valid JSON. No markdown, no comments, no extra text."
        )
        user_msg = (
            "Create a COMPLETE design system for this web project.\n\n"
            "PROJECT:\n"
            f"  Summary: {plan.get('summary', '')}\n"
            f"  Requirements: {'; '.join(str(r)[:100] for r in plan.get('requirements', []))}\n\n"
            f"USER CONTEXT:\n{context[:3000]}\n\n"
            "Generate a design token system as JSON with these EXACT keys:\n"
            "{\n"
            '  "colors": {\n'
            '    "primary": "#hex",\n'
            '    "primaryLight": "#hex",\n'
            '    "primaryDark": "#hex",\n'
            '    "secondary": "#hex",\n'
            '    "accent": "#hex",\n'
            '    "background": "#hex",\n'
            '    "surface": "#hex",\n'
            '    "surfaceHover": "#hex",\n'
            '    "text": "#hex",\n'
            '    "textMuted": "#hex",\n'
            '    "border": "#hex",\n'
            '    "success": "#hex",\n'
            '    "error": "#hex",\n'
            '    "gradient": "linear-gradient(135deg, #hex1, #hex2)"\n'
            "  },\n"
            '  "typography": {\n'
            '    "fontFamily": "\'Inter\', \'Segoe UI\', system-ui, sans-serif",\n'
            '    "headingFamily": "font family for headings or same as body",\n'
            '    "fontSizeBase": "16px",\n'
            '    "fontSizeSmall": "14px",\n'
            '    "fontSizeLarge": "18px",\n'
            '    "h1Size": "2.5rem",\n'
            '    "h2Size": "1.875rem",\n'
            '    "h3Size": "1.5rem",\n'
            '    "lineHeight": "1.6",\n'
            '    "headingWeight": "700",\n'
            '    "bodyWeight": "400"\n'
            "  },\n"
            '  "spacing": {\n'
            '    "xs": "4px",\n'
            '    "sm": "8px",\n'
            '    "md": "16px",\n'
            '    "lg": "24px",\n'
            '    "xl": "32px",\n'
            '    "xxl": "48px",\n'
            '    "sectionPadding": "80px 0"\n'
            "  },\n"
            '  "effects": {\n'
            '    "borderRadius": "12px",\n'
            '    "borderRadiusSmall": "8px",\n'
            '    "borderRadiusLarge": "20px",\n'
            '    "borderRadiusFull": "9999px",\n'
            '    "shadow": "0 4px 6px -1px rgba(0,0,0,0.1), 0 2px 4px -2px rgba(0,0,0,0.1)",\n'
            '    "shadowLarge": "0 20px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.1)",\n'
            '    "shadowGlow": "0 0 20px rgba(primary, 0.3)",\n'
            '    "transition": "all 0.3s cubic-bezier(0.4, 0, 0.2, 1)",\n'
            '    "transitionFast": "all 0.15s ease"\n'
            "  },\n"
            '  "layout": {\n'
            '    "maxWidth": "1200px",\n'
            '    "sidebarWidth": "260px",\n'
            '    "headerHeight": "64px",\n'
            '    "containerPadding": "24px"\n'
            "  },\n"
            '  "components": {\n'
            '    "buttonStyle": "rounded with gradient or solid fill, bold text, subtle shadow, scale on hover",\n'
            '    "cardStyle": "rounded corners, subtle border, shadow, hover lift effect",\n'
            '    "inputStyle": "rounded, border on focus changes to primary color, subtle background",\n'
            '    "navStyle": "sticky/fixed, backdrop blur, subtle bottom border or shadow",\n'
            '    "heroStyle": "describe the hero section visual approach"\n'
            "  }\n"
            "}\n\n"
            "RULES:\n"
            "- If the user specified colors, USE THOSE EXACT COLORS as primary/secondary.\n"
            "- If no colors specified, choose a MODERN, BEAUTIFUL palette (not just blue/gray).\n"
            "- Ensure sufficient contrast (WCAG AA) between text and backgrounds.\n"
            "- The gradient should use the primary and secondary colors.\n"
            "- Make it look PREMIUM and MODERN — think Stripe, Linear, Vercel quality.\n"
        )

        try:
            tokens = self.provider.chat_json(sys_msg, user_msg)
            if not isinstance(tokens, dict) or "colors" not in tokens:
                raise ValueError("Invalid design tokens")
            return tokens
        except Exception:
            logger.exception("DesignSystemAgent failed, using defaults")
            return self._default_tokens()

    @staticmethod
    def _default_tokens() -> dict[str, Any]:
        return {
            "colors": {
                "primary": "#6366f1", "primaryLight": "#818cf8", "primaryDark": "#4f46e5",
                "secondary": "#ec4899", "accent": "#06b6d4",
                "background": "#0f172a", "surface": "#1e293b", "surfaceHover": "#334155",
                "text": "#f1f5f9", "textMuted": "#94a3b8", "border": "rgba(255,255,255,0.1)",
                "success": "#22c55e", "error": "#ef4444",
                "gradient": "linear-gradient(135deg, #6366f1, #ec4899)",
            },
            "typography": {
                "fontFamily": "'Inter', 'Segoe UI', system-ui, sans-serif",
                "headingFamily": "'Inter', 'Segoe UI', system-ui, sans-serif",
                "fontSizeBase": "16px", "fontSizeSmall": "14px", "fontSizeLarge": "18px",
                "h1Size": "2.5rem", "h2Size": "1.875rem", "h3Size": "1.5rem",
                "lineHeight": "1.6", "headingWeight": "700", "bodyWeight": "400",
            },
            "spacing": {
                "xs": "4px", "sm": "8px", "md": "16px", "lg": "24px",
                "xl": "32px", "xxl": "48px", "sectionPadding": "80px 0",
            },
            "effects": {
                "borderRadius": "12px", "borderRadiusSmall": "8px", "borderRadiusLarge": "20px",
                "borderRadiusFull": "9999px",
                "shadow": "0 4px 6px -1px rgba(0,0,0,0.1), 0 2px 4px -2px rgba(0,0,0,0.1)",
                "shadowLarge": "0 20px 25px -5px rgba(0,0,0,0.1), 0 8px 10px -6px rgba(0,0,0,0.1)",
                "transition": "all 0.3s cubic-bezier(0.4, 0, 0.2, 1)",
                "transitionFast": "all 0.15s ease",
            },
            "layout": {
                "maxWidth": "1200px", "sidebarWidth": "260px", "headerHeight": "64px",
                "containerPadding": "24px",
            },
            "components": {
                "buttonStyle": "rounded with solid fill, bold text, shadow, scale on hover",
                "cardStyle": "rounded corners, border, shadow, hover lift",
                "inputStyle": "rounded, focus border primary, subtle bg",
                "navStyle": "sticky, backdrop blur, bottom border",
                "heroStyle": "gradient background with centered text",
            },
        }

    @staticmethod
    def tokens_to_css_vars(tokens: dict[str, Any]) -> str:
        """Convert design tokens to CSS custom properties string."""
        lines = [":root {"]
        colors = tokens.get("colors", {})
        for k, v in colors.items():
            if isinstance(v, str):
                lines.append(f"  --color-{k.replace('_', '-')}: {v};")
        typo = tokens.get("typography", {})
        for k, v in typo.items():
            if isinstance(v, str):
                lines.append(f"  --typo-{k.replace('_', '-')}: {v};")
        spacing = tokens.get("spacing", {})
        for k, v in spacing.items():
            if isinstance(v, str):
                lines.append(f"  --space-{k.replace('_', '-')}: {v};")
        effects = tokens.get("effects", {})
        for k, v in effects.items():
            if isinstance(v, str):
                lines.append(f"  --effect-{k.replace('_', '-')}: {v};")
        layout = tokens.get("layout", {})
        for k, v in layout.items():
            if isinstance(v, str):
                lines.append(f"  --layout-{k.replace('_', '-')}: {v};")
        lines.append("}")
        return "\n".join(lines)
