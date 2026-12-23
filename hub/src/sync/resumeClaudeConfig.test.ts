import { describe, expect, it } from 'bun:test'
import { Store } from '../store'
import { RpcRegistry } from '../socket/rpcRegistry'
import { SyncEngine } from './syncEngine'

function createEngine(store?: Store): SyncEngine {
    const engine = new SyncEngine(
        store ?? new Store(':memory:'),
        {} as never,
        new RpcRegistry(),
        { broadcast() {} } as never
    )
    return engine
}

describe('claude launch profile survives resume', () => {
    // Regression: resumeSessionUnlocked used to call rpcGateway.spawnSession
    // without the trailing claudeConfig argument, so every session revived
    // after a hub/runner restart lost its cc-switch profile and fell back to
    // the global default provider ("the MiniMax session turned into EverAI").
    it('forwards metadata.claudeConfig when resuming an inactive claude session', async () => {
        const store = new Store(':memory:')
        const engine = createEngine(store)

        const machine = engine.getOrCreateMachine(
            'machine-1',
            { host: 'localhost', platform: 'win32', happyCliVersion: '0.37.3' },
            null,
            'default'
        )
        engine.handleMachineAlive({ machineId: machine.id, time: Date.now() })

        const claudeConfig = {
            profileId: 'cc-switch:105b283d-d3f1-4285-b71b-4c9d7d33a534',
            profileName: 'MiniMax',
            settingsPath: 'C:\\Users\\test\\.hapi\\cc-switch\\105b283d.json',
            args: ['--effort', 'xhigh'],
            ccSwitchProviderId: '105b283d-d3f1-4285-b71b-4c9d7d33a534',
            model: 'MiniMax-M4[1m]',
        }
        const session = engine.getOrCreateSession(
            'resume-claude-config',
            {
                path: '/tmp/project',
                host: 'localhost',
                machineId: machine.id,
                flavor: 'claude',
                claudeSessionId: 'native-claude-1',
                claudeConfig,
            },
            { requests: {}, completedRequests: {} },
            'default'
        )

        engine.handleSessionAlive({ sid: session.id, time: Date.now() })
        engine.handleSessionEnd({ sid: session.id, time: Date.now() })
        engine.stop()

        // Simulate a hub restart over the same store: the profile must come
        // back from persisted metadata, not from the dead wrapper's argv.
        const restarted = createEngine(store)
        try {
            restarted.handleMachineAlive({ machineId: machine.id, time: Date.now() })

            let capturedResumeToken: string | undefined
            let capturedExistingSessionId: string | undefined
            let capturedClaudeConfig: unknown
            ;(restarted as any).rpcGateway.spawnSession = async (
                _machineId: string,
                _directory: string,
                agent: string,
                _model?: string,
                _modelReasoningEffort?: string,
                _yolo?: boolean,
                _sessionType?: string,
                _worktreeName?: string,
                resumeSessionId?: string,
                _effort?: string,
                _permissionMode?: string,
                _serviceTier?: string,
                existingSessionId?: string,
                _collaborationMode?: string,
                _copilotAgentMode?: string,
                _startingMode?: string,
                _forkSession?: boolean,
                _reservedSessionId?: string,
                _resumeSessionAt?: string,
                claudeConfig?: unknown
            ) => {
                expect(agent).toBe('claude')
                capturedResumeToken = resumeSessionId
                capturedExistingSessionId = existingSessionId
                capturedClaudeConfig = claudeConfig
                restarted.handleSessionAlive({ sid: session.id, time: Date.now() })
                return { type: 'success', sessionId: session.id }
            }
            ;(restarted as any).rpcGateway.requestSessionConfig = async () => {
                throw new Error('RPC handler not registered')
            }
            ;(restarted as any).waitForSessionActive = async () => true

            const result = await restarted.resumeSession(session.id, 'default')

            expect(result).toMatchObject({ type: 'success', sessionId: session.id })
            expect(capturedResumeToken).toBe('native-claude-1')
            expect(capturedExistingSessionId).toBe(session.id)
            expect(capturedClaudeConfig).toEqual(claudeConfig)
        } finally {
            restarted.stop()
        }
    })
})