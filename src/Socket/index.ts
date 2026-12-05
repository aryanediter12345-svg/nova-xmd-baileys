import { webView, type WebViewOptions, type WebViewResult } from '../Addons/webview'
import { DEFAULT_CONNECTION_CONFIG } from '../Defaults'
import { makePortedSocket } from '../Extras/socket'
import { bindVoiceRecognition } from '../Extras/voice-recognition'
import type { UserFacingSocketConfig } from '../Types'
import { deriveCanonicalCompanionPlatformDisplay } from '../Utils/companion-reg-client-utils'
import { makeVoipClient as createMergedVoipClient, type MergedVoipClient } from '../Voip/socket-client'
import type { MergedVoipClientOptions } from '../Voip/types'
import { makeUsernameSocket } from './username'

// export the last socket layer
const makeWASocket = (config: UserFacingSocketConfig) => {
	const newConfig = {
		...DEFAULT_CONNECTION_CONFIG,
		...config
	}

	// Derived here, after the merge, from whichever `browser` won -- default or
	// overridden -- rather than baked into DEFAULT_CONNECTION_CONFIG for the
	// default browser alone. A caller who overrides `browser` without also
	// setting `companionPlatformDisplay` still gets a value that matches
	// their actual browser instead of one left over from the default, and
	// `deriveCanonicalCompanionPlatformDisplay` maps it to a canonical
	// browser/OS pair the server accepts rather than echoing a custom
	// browser[0]/browser[1] verbatim.
	if (!config.companionPlatformDisplay) {
		newConfig.companionPlatformDisplay = deriveCanonicalCompanionPlatformDisplay(newConfig.browser)
	}

	// NOTE (nova-xmd-baileys): the base fork this was built from force-rewrote browser[0]
	// (the product name shown under WhatsApp's "Linked devices") to its own brand string,
	// unconditionally, for every caller. We deliberately removed that rewrite: a caller's
	// device-identity tuple (e.g. Browsers.ubuntu('Chrome')) controls pairing-code
	// acceptance and the Linked-devices label, and overwriting browser[0] without testing
	// against a live server risks the same "phone is incorrect" pairing rejection seen when
	// mismatched platform/product values are sent (see Browsers.android() upstream issue).
	// `browser` is left exactly as the caller configured it.

	// last layer: methods ported from other forks (src/Extras)
	const sock = makePortedSocket(makeUsernameSocket(newConfig), {
		mediaCache: newConfig.mediaCache,
		options: newConfig.options,
		emitOwnEvents: newConfig.emitOwnEvents
	})

	// Add a socket-bound factory for the unified VoIP facade. The top-level
	// `makeVoipClient(sock, options)` export remains available as well. One
	// facade per socket prevents independent clients from competing for signaling.
	let attachedMergedVoipClient: MergedVoipClient | null = null
	const makeSocketVoipClient = async (options: MergedVoipClientOptions = {}) => {
		if (attachedMergedVoipClient) {
			throw new Error(
				'This socket already has a VoIP client. Reuse the existing client instead of attaching a second one.'
			)
		}

		const client = await createMergedVoipClient(sock, options)
		attachedMergedVoipClient = client
		sock.registerSocketEndHandler(() => {
			client.disconnect()
		})
		return client
	}

	// opt-in voice-note transcription (config.voiceRecognition = { enabled, transcribe, ... })
	bindVoiceRecognition(sock, newConfig)

	// opt-in anti-crash guard (config.AnchorGuard = true), ported from Elaina Baileys. The guard package
	// (@rexxhayanasi/elaina-anchorguard) ships as a dependency but is imported lazily, so a missing copy only warns
	if (newConfig.AnchorGuard) {
		const anchorGuardPackage = '@rexxhayanasi/elaina-anchorguard'
		import(anchorGuardPackage)
			.then(({ createAntiBugGuard }) => {
				;(sock as any).anchorGuard = createAntiBugGuard(sock, {
					logger: sock.logger,
					...(newConfig.AnchorGuardConfig || {})
				})
			})
			.catch((error: Error) => {
				sock.logger?.warn(
					{ error: error.message },
					`AnchorGuard is enabled but ${anchorGuardPackage} is not installed. Run: npm install ${anchorGuardPackage}`
				)
			})
	}

	// In-app HTML webview, bound to this socket so callers do not have to pass it back in:
	//   await sock.webView(jid, { html })
	// The standalone `webView(sock, jid, options)` export stays for code that already passes the socket.
	const boundWebView = (chatId: string, options: WebViewOptions): Promise<WebViewResult> =>
		webView(sock, chatId, options)

	return Object.assign(sock, {
		makeVoipClient: makeSocketVoipClient,
		webView: boundWebView,
		web: boundWebView,
		sendHtmlWebview: boundWebView
	})
}

export default makeWASocket
