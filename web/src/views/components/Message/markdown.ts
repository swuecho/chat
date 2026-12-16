import MarkdownIt from 'markdown-it'
import mdKatex from '@vscode/markdown-it-katex'
import hljs from 'highlight.js'
import { t } from '@/locales'
import { escapeBrackets, escapeDollarNumber } from '@/utils/string'

function highlightBlock(str: string, lang: string) {
  return `<pre class="code-block-wrapper"><div class="code-block-header"><span class="code-block-header__lang">${lang}</span><span class="code-block-header__copy">${t('chat.copyCode')}</span></div><code class="hljs code-block-body ${lang}">${str}</code></pre>`
}

const mdi = new MarkdownIt({
  html: false,
  linkify: true,
  highlight(code, language) {
    if (language && hljs.getLanguage(language))
      return highlightBlock(hljs.highlight(language, code, true).value, language)
    return highlightBlock(hljs.highlightAuto(code).value, '')
  },
})

mdi.use(mdKatex)

// Renders chat message markdown with code highlighting and KaTeX math.
export function renderMessageMarkdown(text: string): string {
  return mdi.render(escapeBrackets(escapeDollarNumber(text)))
}
