/**
 * 转义 HTML 字符
 * @param source
 */

/**
 * 复制文本
 * @param options Copy options
 * @param options.text Text to copy
 * @param options.origin Use a textarea to preserve line breaks (default true)
 */
export function copyText(options: { text: string, origin?: boolean }) {
  const props = { origin: true, ...options }

  let input: HTMLInputElement | HTMLTextAreaElement

  if (props.origin)
    input = document.createElement('textarea')
  else
    input = document.createElement('input')

  input.setAttribute('readonly', 'readonly')
  input.value = props.text
  document.body.appendChild(input)
  input.select()
  if (document.execCommand('copy'))
    document.execCommand('copy')
  document.body.removeChild(input)
}
