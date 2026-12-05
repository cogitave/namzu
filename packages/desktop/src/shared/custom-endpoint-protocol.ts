export interface CustomEndpointInput {
	name: string
	baseUrl: string
	wireKind: 'chat-completions' | 'messages'
	headerNames?: string[]
	models: string[]
}

export interface CustomEndpointView extends CustomEndpointInput {
	id: string
}

export interface CustomEndpointsView {
	editable: boolean
	endpoints: CustomEndpointView[]
}

export type CustomEndpointCheck =
	| 'ok'
	| 'invalid-configuration'
	| 'endpoint-unreachable'
	| 'key-rejected'
	| 'model-unavailable'

export type CustomEndpointAction =
	| { action: 'add'; endpoint: CustomEndpointInput; credential?: string }
	| {
			action: 'change'
			id: string
			endpoint: CustomEndpointInput
			credential?: string | null
	  }
	| { action: 'remove' | 'check'; id: string }
