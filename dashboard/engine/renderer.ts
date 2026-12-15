import type { DeserializedSnapshot } from './snapshot.js'

const blockedElements = [
    'applet',
    'base',
    'embed',
    'fencedframe',
    'frame',
    'frameset',
    'iframe',
    'object',
    'noscript',
    'portal',
    'script',
    'template',
]

function sanitizeDocument(document: Document): string {
	const sanitizedDocument = document.cloneNode(true) as Document

	for (const tagName of blockedElements) {
		sanitizedDocument.querySelectorAll(tagName).forEach((element) => {
			element.remove()
		})
	}

	sanitizedDocument
		.querySelectorAll('meta[http-equiv]')
		.forEach((element) => element.remove())

	sanitizedDocument.querySelectorAll('a, area').forEach((element) => {
		element.removeAttribute('href')
		element.removeAttribute('xlink:href')
		element.removeAttribute('target')
		element.removeAttribute('ping')
		element.removeAttribute('download')
	})

	sanitizedDocument.querySelectorAll('form').forEach((element) => {
		element.removeAttribute('action')
		element.removeAttribute('target')
		element.setAttribute('inert', '')
	})

	sanitizedDocument.querySelectorAll('*').forEach((element) => {
		for (const attribute of Array.from(element.attributes)) {
			const name = attribute.name.toLowerCase()
			const value = attribute.value.trim()

			if (name.startsWith('on')) {
				element.removeAttribute(attribute.name)
				continue
			}

			if (name === 'formaction') {
				element.removeAttribute(attribute.name)
				continue
			}

			if (
				['href', 'src', 'xlink:href', 'action', 'poster'].includes(name)
			) {
				const normalizedValue = value.replace(/[\u0000-\u0020]+/g, '')
				if (/^(javascript|vbscript):/i.test(normalizedValue)) {
					element.removeAttribute(attribute.name)
				}
			}
		}
	})

	const contentSecurityPolicy = sanitizedDocument.createElement('meta')
	contentSecurityPolicy.httpEquiv = 'Content-Security-Policy'
	contentSecurityPolicy.content =
		"default-src 'none'; img-src data: blob: https: http:; style-src 'unsafe-inline' https: http:; font-src data: https: http:; media-src data: blob: https: http:"
	sanitizedDocument.head.prepend(contentSecurityPolicy)

	return `<!doctype html>${sanitizedDocument.documentElement.outerHTML}`
}

export class SnapshotRenderer {
	private iframe: HTMLIFrameElement | null = null

	async render(
		snapshot: DeserializedSnapshot,
		container: HTMLElement,
	): Promise<void> {
		if (
			!Number.isFinite(snapshot.width) ||
			snapshot.width < 0 ||
			!Number.isFinite(snapshot.height) ||
			snapshot.height < 0
		) {
			throw new Error('Snapshot has invalid viewport dimensions')
		}

		this.destroy()

		const iframe = document.createElement('iframe')
		iframe.setAttribute('sandbox', 'allow-same-origin')
		iframe.style.width = `${snapshot.width}px`
		iframe.style.height = `${snapshot.height}px`
		iframe.style.border = 'none'

		this.iframe = iframe
		container.appendChild(iframe)

		await new Promise<void>((resolve, reject) => {
			const onLoad = () => {
				iframe.removeEventListener('error', onError)

				try {
					const replayDocument = iframe.contentDocument
					const replayWindow = iframe.contentWindow
					if (!replayDocument || !replayWindow) {
						throw new Error('Unable to access replay document')
					}

					replayWindow.scrollTo(snapshot.scrollX, snapshot.scrollY)
					resolve()
				} catch (error) {
					reject(error)
				}
			}

			const onError = () => {
				iframe.removeEventListener('load', onLoad)
				reject(new Error('Failed to load snapshot in replay iframe'))
			}

			iframe.addEventListener('load', onLoad, { once: true })
			iframe.addEventListener('error', onError, { once: true })
			iframe.srcdoc = sanitizeDocument(snapshot.document)
		})
	}

	getDocument(): Document | null {
		return this.iframe?.contentDocument ?? null
	}

	getWindow(): Window | null {
		return this.iframe?.contentWindow ?? null
	}

	destroy(): void {
		this.iframe?.remove()
		this.iframe = null
	}
}
