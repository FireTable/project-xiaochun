/**
 * scripts/empirical_challenge_gen2_iter2.ts
 *
 * EMPIRICAL ADVERSARIAL STRESS TEST SUITE for challenger_gen2_iter2:
 * 1. Intent Router Adversarial & Compound Utterance Testing:
 *    - Validates that companion expressions containing heavy technical requests correctly trigger HEAVY (no false negatives).
 *    - Validates that natural English chat under 120 chars routes to CHAT.
 *    - Evaluates accuracy and latency boundaries.
 * 2. LiveOrchestrator Synchronous Concurrency & Barge-in Oracle:
 *    - Synchronous amendment inside onDelegateStarted (must succeed, amendActiveHeavyTask = true).
 *    - Synchronous barge-in inside onDelegateStarted (must abort cleanly, zero zombie tasks, activeFrontTurn cleared).
 *    - Synchronous barge-in during speculative commit with HEAVY delegation.
 *    - Rapid turn pipeline: heavy turn -> synchronous barge-in -> immediate subsequent CHAT turn in same tick.
 * 3. Bimodal Turn Fusion English Incomplete Clause Symmetrical Oracle:
 *    - Validates trailing 'without' and unclosed clauses ('because of', 'due to', 'even though', etc.) are held as INCOMPLETE.
 *    - Validates that completed sentences with commas/terminal punctuation are committed as COMPLETE (no false holds).
 */

import { createIntentRouterClient } from '../src/live/router/index.ts';
import { LiveOrchestrator } from '../src/live/brain/liveOrchestrator.ts';
import { decideBimodalTurn } from '../src/live/turn/bimodalTurnFusion.ts';
import type { DuplexTurnProbs } from '../src/live/turn/types.ts';
import type {
  BrainKVRuntimeAdapter,
  BrainStreamChunk,
  BrainGenerateRequest,
} from '../src/live/brain/types.ts';

function createScriptedKvAdapter(options?: {
  replyText?: string;
  tokenDelayMs?: number;
}): BrainKVRuntimeAdapter & {
  calls: BrainGenerateRequest[];
} {
  const reply = options?.replyText ?? '稍等我两秒，我这就去排查！';
  const delay = options?.tokenDelayMs ?? 5;
  const calls: BrainGenerateRequest[] = [];

  return {
    calls,
    streamChat(req: BrainGenerateRequest): AsyncIterable<BrainStreamChunk> {
      calls.push(req);
      const words = reply.split('');
      return (async function* () {
        for (const w of words) {
          if (req.signal?.aborted) throw new Error('Aborted');
          if (delay > 0) {
            await new Promise((r) => setTimeout(r, delay));
          }
          if (req.signal?.aborted) throw new Error('Aborted');
          yield { delta: w };
        }
      })();
    },
    interruptGenerate() {},
    async xcRollbackLastTurn() {
      return { popped: 10, remaining: 20 };
    },
    async xcTruncateReplyToHeard(heardText: string) {
      return { truncated: true, poppedTokens: 5, remainingTokens: 20 + heardText.length };
    },
    async resetChat() {},
  };
}

async function runAdversarialSuite() {
  console.log('🚀 Running Empirical Challenge Gen2 Iteration 2 Adversarial Stress Suite...\n');
  let passCount = 0;
  let failCount = 0;

  function assert(condition: boolean, label: string, detail?: string) {
    if (condition) {
      passCount++;
      console.log(`  ✅ PASS: ${label}${detail ? ` (${detail})` : ''}`);
    } else {
      failCount++;
      console.error(`  ❌ FAIL: ${label}${detail ? ` (${detail})` : ''}`);
    }
  }

  // =========================================================================
  // 1. INTENT ROUTER ADVERSARIAL & COMPOUND STRESS
  // =========================================================================
  console.log('=================================================================');
  console.log('SUITE 1: INTENT ROUTER ADVERSARIAL & COMPOUND EVALUATION');
  console.log('=================================================================');

  const client = createIntentRouterClient();
  await client.init();

  // Test 1.1: Mixed Companion + Heavy Diagnostic Queries (Guardrail must NOT bypass to CHAT!)
  const compoundQueries = [
    {
      text: '小春今天海风真舒服，帮我排查一下 WebGPU memory leak 吧',
      expected: 'HEAVY',
      desc: 'Companion greeting + diagnostic action + tech entity',
    },
    {
      text: 'Your dress looks lovely today, can you deeply analyze this iOS TBDR WebGPU bug?',
      expected: 'HEAVY',
      desc: 'English compliment + deeply analyze + tech entity',
    },
    {
      text: '今天天气真好，帮我写一个 WGSL compute shader 实现高斯模糊卷积核',
      expected: 'HEAVY',
      desc: 'Weather chat + code implementation + tech entity',
    },
    {
      text: '在这个 3D scene 里，帮我调试一下为什么 Chrome DevTools 显示 ArrayBuffer 内存泄漏',
      expected: 'HEAVY',
      desc: '3D scene + debug action + tech entity',
    },
    {
      text: '别忘了喝水哦，顺便帮我重构这段状态机代码避免深层嵌套 if-else',
      expected: 'HEAVY',
      desc: 'Companion care + refactoring action',
    },
  ];

  for (const q of compoundQueries) {
    const pred = await client.predict(q.text);
    assert(
      pred.intent === q.expected,
      `Compound query: ${q.desc}`,
      `Intent: ${pred.intent}, Conf: ${pred.confidence.toFixed(3)}, Source: ${pred.source}`,
    );
  }

  // Test 1.2: Boundary Queries (Short chit-chat with tech words without diagnostic actions)
  const falsePositiveTrapQueries = [
    {
      text: '这个 3D scene 看起来好漂亮呀, did you style it yourself?',
      expected: 'CHAT',
      desc: '3D scene mention without diagnostic action',
    },
    {
      text: 'My laptop fan 正在狂转, 今天天气实在太 hot 了。',
      expected: 'CHAT',
      desc: 'Fan mention without diagnostic action',
    },
    {
      text: '海边的海风真舒服，裙子也很漂亮。',
      expected: 'CHAT',
      desc: 'Pure companion pleasantry',
    },
    {
      text: 'You look lovely today in this ocean breeze!',
      expected: 'CHAT',
      desc: 'English companion compliment',
    },
  ];

  for (const q of falsePositiveTrapQueries) {
    const pred = await client.predict(q.text);
    assert(
      pred.intent === q.expected,
      `False positive trap query: ${q.desc}`,
      `Intent: ${pred.intent}, Conf: ${pred.confidence.toFixed(3)}, Source: ${pred.source}`,
    );
  }

  // =========================================================================
  // 2. LIVEORCHESTRATOR SYNCHRONOUS CONCURRENCY & BARGE-IN ORACLE
  // =========================================================================
  console.log('\n=================================================================');
  console.log('SUITE 2: LIVEORCHESTRATOR SYNCHRONOUS CONCURRENCY ORACLE');
  console.log('=================================================================');

  // Test 2.1: Synchronous amendment inside onDelegateStarted succeeds
  {
    const adapter = createScriptedKvAdapter();
    let amendSuccess = false;
    let turnIdReceived = -1;

    const orchestrator = new LiveOrchestrator({
      kvAdapter: adapter,
      intentRouter: client,
      events: {
        onDelegateStarted: (task, turnId) => {
          turnIdReceived = turnId;
          amendSuccess = orchestrator.amendActiveHeavyTask('尤其是开启 bloom 的时候');
        },
      },
    });

    const heavyPrompt = '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA';
    await orchestrator.handleUserTurn(heavyPrompt, 'zh');

    assert(turnIdReceived > 0, 'onDelegateStarted fired with valid turnId', `turnId=${turnIdReceived}`);
    assert(amendSuccess === true, 'Synchronous amendActiveHeavyTask returned true');
    assert(
      orchestrator.state === 'thinking' || orchestrator.state === 'idle',
      'Orchestrator settled to valid background state (thinking or idle)',
      `state=${orchestrator.state}`,
    );
  }

  // Test 2.2: Synchronous barge-in inside onDelegateStarted aborts turn cleanly with 0 zombie tasks
  {
    const adapter = createScriptedKvAdapter({ tokenDelayMs: 50 });
    let bargeInPromise: Promise<any> | null = null;
    let frontDeltasEmitted = 0;

    const orchestrator = new LiveOrchestrator({
      kvAdapter: adapter,
      intentRouter: client,
      events: {
        onDelegateStarted: (_task, _turnId) => {
          // Synchronous barge-in right inside delegate callback!
          bargeInPromise = orchestrator.handleBargeIn('不用查了，停');
        },
        onFrontDelta: () => {
          frontDeltasEmitted++;
        },
      },
    });

    const heavyPrompt = '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA';
    const turnResult = await orchestrator.handleUserTurn(heavyPrompt, 'zh');
    const bargeInResult = await bargeInPromise;

    assert(turnResult === null, 'handleUserTurn returns null on synchronous barge-in');
    assert(bargeInResult !== null && bargeInResult.truncated === true, 'handleBargeIn returned truncated: true');
    assert(frontDeltasEmitted === 0, 'Zero front deltas emitted after synchronous barge-in');
    assert(orchestrator.activeFrontTurn === null, 'activeFrontTurn is cleanly null');
    assert(orchestrator.state === 'listening', 'State transitioned to listening after barge-in');
  }

  // Test 2.3: Rapid Turn Transition: Heavy Turn synchronously barged-in, followed by immediate CHAT turn
  {
    const adapter = createScriptedKvAdapter({ replyText: '小春在这里呢！', tokenDelayMs: 5 });
    let chatReply = '';

    const orchestrator = new LiveOrchestrator({
      kvAdapter: adapter,
      intentRouter: client,
      events: {
        onDelegateStarted: () => {
          void orchestrator.handleBargeIn('打住');
        },
        onFrontDelta: (_delta, cleanAccum) => {
          chatReply = cleanAccum;
        },
      },
    });

    // Turn 1: Heavy with immediate barge-in
    await orchestrator.handleUserTurn('帮我查一下 WebGPU 内存泄漏', 'zh');

    // Turn 2: Immediate casual CHAT turn in sequence
    const chatResult = await orchestrator.handleUserTurn('小春在吗？', 'zh');

    assert(chatResult !== null, 'Subsequent CHAT turn executed successfully');
    assert(chatReply.includes('小春在这里呢'), 'CHAT turn emitted response cleanly without zombie interference');
    assert(orchestrator.activeFrontTurn === null, 'activeFrontTurn is null after CHAT turn completion');
    assert(orchestrator.state === 'idle', 'Orchestrator returned to idle state');
  }

  // =========================================================================
  // 3. BIMODAL TURN FUSION ENGLISH INCOMPLETE CLAUSE ORACLE
  // =========================================================================
  console.log('\n=================================================================');
  console.log('SUITE 3: BIMODAL TURN FUSION ENGLISH INCOMPLETE CLAUSE ORACLE');
  console.log('=================================================================');

  const probsAcousticComplete: DuplexTurnProbs = {
    COMPLETE: 0.90,
    INCOMPLETE: 0.05,
    BACKCHANNEL: 0.03,
    WAIT_INTERRUPT: 0.02,
  };

  // Trailing incomplete cues (must be held as INCOMPLETE and NOT committed as COMPLETE)
  const incompleteEnglishPhrases = [
    'if we run the compute pipeline without',
    'because of the network partition problem',
    'due to the unexpected latency spike',
    'even though the benchmark passed',
    'as long as the worker is running',
    'even if the cluster goes down',
    'in order to optimize the memory usage',
    'we should proceed with',
    'tell me more about',
    'I want to know if',
  ];

  // At pauseMs = 700 ms (>= 650 ms), action must be HOLD_SOFT with turnClass: INCOMPLETE
  for (const phrase of incompleteEnglishPhrases) {
    const decision = decideBimodalTurn({
      pcm16k: new Float32Array(1600),
      stableText: phrase,
      tailText: '',
      pauseMs: 700,
      speechDurationMs: 900,
      rmsDb: -18,
      assistantSpeaking: false,
      probs: probsAcousticComplete,
    });

    assert(
      decision.turnClass === 'INCOMPLETE' && decision.action === 'HOLD_SOFT',
      `Hold English incomplete clause (pause 700ms): "${phrase}"`,
      `turnClass=${decision.turnClass}, action=${decision.action}`,
    );
  }

  // At pauseMs = 250 ms (< 650 ms), action must be CONTINUE_WAITING with turnClass: INCOMPLETE (NEVER commit!)
  for (const phrase of incompleteEnglishPhrases) {
    const decision = decideBimodalTurn({
      pcm16k: new Float32Array(1600),
      stableText: phrase,
      tailText: '',
      pauseMs: 250,
      speechDurationMs: 900,
      rmsDb: -18,
      assistantSpeaking: false,
      probs: probsAcousticComplete,
    });

    assert(
      decision.turnClass === 'INCOMPLETE' && decision.action === 'CONTINUE_WAITING',
      `Continue waiting on English incomplete clause (pause 250ms): "${phrase}"`,
      `turnClass=${decision.turnClass}, action=${decision.action}`,
    );
  }

  // Completed sentences with subordinate phrases followed by punctuation / consequence (must NOT be held!)
  const completeEnglishPhrases = [
    'Because of the network partition problem, we aborted the request.',
    'Due to the unexpected latency spike, the cluster restarted.',
    'Even though the benchmark passed, latency was slightly high.',
    'As long as the worker is running, the service is healthy.',
    'In order to optimize memory, we disabled bloom.',
    'We finished the deployment without any issues.',
    'The pipeline ran smoothly without dropping frames.',
  ];

  for (const phrase of completeEnglishPhrases) {
    const decision = decideBimodalTurn({
      pcm16k: new Float32Array(1600),
      stableText: phrase,
      tailText: '',
      pauseMs: 400,
      speechDurationMs: 1400,
      rmsDb: -18,
      assistantSpeaking: false,
      probs: probsAcousticComplete,
    });

    assert(
      decision.turnClass === 'COMPLETE' && decision.action === 'COMMIT_USER_TURN',
      `Commit completed sentence: "${phrase}"`,
      `turnClass=${decision.turnClass}, action=${decision.action}`,
    );
  }

  console.log('\n=================================================================');
  console.log(`🏁 ADVERSARIAL CHALLENGE SUMMARY: ${passCount} PASSED, ${failCount} FAILED`);
  console.log('=================================================================');

  if (failCount > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runAdversarialSuite().catch((err) => {
  console.error('Adversarial suite crashed:', err);
  process.exit(1);
});
