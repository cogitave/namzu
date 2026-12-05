import type { BrowserTabView } from '../shared/browser-pane.js'

export interface LinkClick {
	ctrlKey: boolean
	metaKey: boolean
	button: number
}

export function decideBrowserLink(
	click: LinkClick | undefined,
	openLinksInBrowser: boolean,
	atCap: boolean,
	hasMatch: boolean,
): 'external' | 'newTab' | 'switchTab' {
	const reverse = !!click && (click.ctrlKey || click.metaKey || click.button === 1)
	if (openLinksInBrowser === reverse) return 'external'
	if (hasMatch) return 'switchTab'
	return atCap ? 'external' : 'newTab'
}

function linkAddress(address: string): string | undefined {
	try {
		const url = new URL(address)
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
		url.hash = ''
		url.pathname = url.pathname.replace(/\/+$/, '')
		return url.href
	} catch {
		return undefined
	}
}

export function matchingPersonTab(tabs: readonly BrowserTabView[], url: string) {
	const address = linkAddress(url)
	if (address === undefined) return undefined
	return tabs.find((tab) => tab.owner === 'person' && linkAddress(tab.address) === address)
}
