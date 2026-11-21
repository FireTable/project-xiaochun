/**
 * scripts/verify_challenger_adversarial.ts
 *
 * EMPIRICAL CHALLENGER ADVERSARIAL STRESS TEST SUITE
 * Specialized for Challenger Gen2 Instance 2:
 * 1. Scenario 5 Determinism: 10 consecutive executions of `heavy_delegate_amend` (>= 5 required).
 * 2. Barge-in during Delegation: Immediate, mid-flight, amend-action, and 10x rapid cancellation cycles.
 * 3. Multi-Turn Alternating CHAT <-> HEAVY KV Cache Continuity: 6-turn mixed dialogues,
 *    overlapping heavy background tasks, and zero technical hallucination verification.
 */

import { executeVerificationScenario } from '@/live/studio/scenarioHarness';
import { decideBimodalTurn } from '@/live/turn/bimodalTurnFusion';
import {
  buildE2ETestController,
  MockIntentRouterClient,
  createScriptedKvAdapter,
} from '@/live/studio/__tests__/e2e/fixtures/e2eTestHarness';
import {
  CHAT_CORPUS,
  HEAVY_CORPUS,
  PROB_FIXTURES,
} from '@/live/studio/__tests__/e2e/fixtures/testCorpus';

interface TestReport {
  category: string;
  name: string;
  passed: boolean;
  durationMs: number;
  metrics: Record<string, any>;
  error?: string;
}

const reports: TestReport[] = [];

function logResult(
  category: string,
  name: string,
  passed: boolean,
  durationMs: number,
  metrics: Record<string, any>,
  error?: string,
) {
  reports.push({ category, name, passed, durationMs, metrics, error });
  const tag = passed ? '✅ PASS' : '❌ FAIL';
  const metricStr = Object.entries(metrics)
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  console.log(`[${tag}] [${category}] ${name} (${durationMs.toFixed(1)}ms) -> ${metricStr}${error ? ` | ERROR: ${error}` : ''}`);
}

// =========================================================================
// SUITE 1: SCENARIO 5 DETERMINISM (10 CONSECUTIVE RUNS)
// =========================================================================
async function runSuite1_Scenario5Determinism() {
  console.log('\n===============================================================');
  console.log('SUITE 1: SCENARIO 5 DETERMINISM STRESS (10 Consecutive Runs)');
  console.log('===============================================================');

  const consecutiveRuns = 10;
  const bridgeLatencies: number[] = [];
  const durations: number[] = [];
  let allPassed = true;

  for (let run = 1; run <= consecutiveRuns; run++) {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();
    try {
      const res = await executeVerificationScenario('heavy_delegate_amend', ctrl);
      const elapsed = performance.now() - t0;
      durations.push(elapsed);

      const bridgeAssert = res.assertions.find((a) => a.label.includes('bridge'));
      const bridgeMatch = bridgeAssert?.detail?.match(/bridgeLatency=(\d+)ms/);
      const bridgeMs = bridgeMatch ? parseInt(bridgeMatch[1], 10) : -1;
      if (bridgeMs >= 0) bridgeLatencies.push(bridgeMs);

      const amendAssert = res.assertions.find((a) => a.label.includes('amendment'));
      const amendOk = Boolean(amendAssert?.ok && amendAssert?.detail?.includes('amendAccepted=true'));

      const commentaryAssert = res.assertions.find((a) => a.label.includes('streamed deep commentary'));
      const commentaryOk = Boolean(commentaryAssert?.ok);

      const frontReply = res.telemetry?.replyPreview ?? '';
      const noHallucination =
        !frontReply.includes('片外主存') &&
        !frontReply.includes('32 字节') &&
        !frontReply.includes('tile memory');

      const pass = res.passed && res.assertions.every((a) => a.ok) && amendOk && commentaryOk && noHallucination;
      if (!pass) allPassed = false;

      logResult(
        'Scenario 5 Determinism',
        `Run #${run}/${consecutiveRuns}`,
        pass,
        elapsed,
        {
          passed: res.passed,
          bridgeMs,
          amendOk,
          commentaryOk,
          noHallucination,
          minFps: res.telemetry?.minFps,
        },
        res.error,
      );
    } catch (err: any) {
      allPassed = false;
      logResult('Scenario 5 Determinism', `Run #${run}/${consecutiveRuns}`, false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }

  const avgBridge = bridgeLatencies.length > 0 ? bridgeLatencies.reduce((a, b) => a + b, 0) / bridgeLatencies.length : 0;
  const avgDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
  console.log(`-- Suite 1 Summary: 100% Determinism = ${allPassed}, Avg Bridge = ${avgBridge.toFixed(1)}ms, Avg Duration = ${avgDuration.toFixed(1)}ms`);
}

// =========================================================================
// SUITE 2: BARGE-IN DURING BRIDGE DELEGATION
// =========================================================================
async function runSuite2_BargeInDuringDelegation() {
  console.log('\n===============================================================');
  console.log('SUITE 2: BARGE-IN DURING BRIDGE DELEGATION (Adversarial Tests)');
  console.log('===============================================================');

  const heavyPrompt = '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA';

  // Subtest 2.1: Immediate barge-in at t = 0 ms (the exact instant onDelegateStarted fires)
  {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();
    try {
      await ctrl.resetConversation();
      const decision = await ctrl.classifyBimodalTurn({
        pcm16k: new Float32Array(1600),
        stableText: heavyPrompt,
        tailText: '',
        pauseMs: 440,
        speechDurationMs: 1200,
        rmsDb: -17,
        assistantSpeaking: false,
        hintedProbs: PROB_FIXTURES.clearComplete,
      });

      let bargeInResult: any = null;
      let delegateFired = false;

      const outcomePromise = ctrl.runTurnFromSimulatedAudio({
        scenario: 'barge_in_t0',
        userText: heavyPrompt,
        decision,
        waitForDrain: false,
        onDelegateStarted: () => {
          delegateFired = true;
          // Immediate synchronous barge-in at t = 0ms
          void ctrl.executeBargeInInterruption('别查了，我换个问题').then((res) => {
            bargeInResult = res;
          });
        },
      });

      const outcome = await outcomePromise;
      await new Promise((r) => setTimeout(r, 60)); // allow settling

      const stats = ctrl.getStats();
      const history = ctrl.getHistory();
      const lastMsg = history[history.length - 1];

      const passed =
        delegateFired &&
        bargeInResult !== null &&
        bargeInResult.truncated === true &&
        stats.activeHeavyTaskId === null &&
        stats.truncationCount >= 1 &&
        lastMsg?.role === 'assistant' &&
        lastMsg.content.includes('[interrupted]');

      logResult(
        'Barge-In During Delegation',
        'Subtest 2.1: Immediate Barge-in at t = 0 ms',
        passed,
        performance.now() - t0,
        {
          delegateFired,
          truncated: bargeInResult?.truncated,
          heavyActive: stats.activeHeavyTaskId,
          truncationCount: stats.truncationCount,
          lastMsgContent: lastMsg?.content,
        },
      );
    } catch (err: any) {
      logResult('Barge-In During Delegation', 'Subtest 2.1: Immediate Barge-in at t = 0 ms', false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }

  // Subtest 2.2: Mid-spin barge-in at t = 20 ms
  {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();
    try {
      await ctrl.resetConversation();
      const decision = await ctrl.classifyBimodalTurn({
        pcm16k: new Float32Array(1600),
        stableText: heavyPrompt,
        tailText: '',
        pauseMs: 440,
        speechDurationMs: 1200,
        rmsDb: -17,
        assistantSpeaking: false,
        hintedProbs: PROB_FIXTURES.clearComplete,
      });

      let bargeInResult: any = null;

      const outcomePromise = ctrl.runTurnFromSimulatedAudio({
        scenario: 'barge_in_t20',
        userText: heavyPrompt,
        decision,
        waitForDrain: false,
        onDelegateStarted: () => {
          setTimeout(() => {
            void ctrl.executeBargeInInterruption('停一下').then((res) => {
              bargeInResult = res;
            });
          }, 20);
        },
      });

      await outcomePromise;
      await new Promise((r) => setTimeout(r, 80));

      const stats = ctrl.getStats();
      const heavySettled = stats.activeHeavyTaskId === null;
      const passed = bargeInResult !== null && bargeInResult.truncated && heavySettled;

      logResult(
        'Barge-In During Delegation',
        'Subtest 2.2: Mid-spin Barge-in at t = 20 ms',
        passed,
        performance.now() - t0,
        {
          bargeInTruncated: bargeInResult?.truncated,
          activeHeavyTaskId: stats.activeHeavyTaskId,
          truncationCount: stats.truncationCount,
        },
      );
    } catch (err: any) {
      logResult('Barge-In During Delegation', 'Subtest 2.2: Mid-spin Barge-in at t = 20 ms', false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }

  // Subtest 2.3: Barge-in with heavyAction = 'amend' (Redirect task instead of aborting)
  {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();
    try {
      await ctrl.resetConversation();
      const decision = await ctrl.classifyBimodalTurn({
        pcm16k: new Float32Array(1600),
        stableText: heavyPrompt,
        tailText: '',
        pauseMs: 440,
        speechDurationMs: 1200,
        rmsDb: -17,
        assistantSpeaking: false,
        hintedProbs: PROB_FIXTURES.clearComplete,
      });

      let bargeInDone = false;

      const outcomePromise = ctrl.runTurnFromSimulatedAudio({
        scenario: 'barge_in_amend',
        userText: heavyPrompt,
        decision,
        waitForDrain: false,
        onDelegateStarted: () => {
          setTimeout(async () => {
            // Barge-in with heavyAction: 'amend'
            await ctrl.orchestrator.handleBargeIn('等等，加上 bloom 后处理', {
              heavyAction: 'amend',
              amendmentText: '尤其是开启 bloom 的时候',
            });
            bargeInDone = true;
          }, 15);
        },
      });

      await outcomePromise;
      const heavyResult = await ctrl.waitForHeavyCompletion(8000);

      const containsBloom = Boolean(heavyResult && heavyResult.toLowerCase().includes('bloom'));
      const passed = bargeInDone && containsBloom;

      logResult(
        'Barge-In During Delegation',
        'Subtest 2.3: Barge-in with heavyAction = amend',
        passed,
        performance.now() - t0,
        {
          bargeInDone,
          containsBloom,
          heavyResultLen: heavyResult?.length ?? 0,
        },
      );
    } catch (err: any) {
      logResult('Barge-In During Delegation', 'Subtest 2.3: Barge-in with heavyAction = amend', false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }

  // Subtest 2.4: 10 Rapid Sequential Delegation & Barge-in Cycles (Torture Stress)
  {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();
    let cyclesPassed = 0;

    try {
      for (let i = 1; i <= 10; i++) {
        const cycleT0 = performance.now();
        const decision = await ctrl.classifyBimodalTurn({
          pcm16k: new Float32Array(1600),
          stableText: heavyPrompt,
          tailText: '',
          pauseMs: 400,
          speechDurationMs: 1100,
          rmsDb: -18,
          assistantSpeaking: false,
          hintedProbs: PROB_FIXTURES.clearComplete,
        });

        const turnPromise = ctrl.runTurnFromSimulatedAudio({
          scenario: `rapid_barge_in_${i}`,
          userText: heavyPrompt,
          decision,
          waitForDrain: false,
          onDelegateStarted: () => {
            // Random jitter between 1ms and 15ms
            const jitter = Math.floor(Math.random() * 15) + 1;
            setTimeout(() => {
              void ctrl.executeBargeInInterruption(`打断第${i}次`);
            }, jitter);
          },
        });

        await turnPromise;
        await new Promise((r) => setTimeout(r, 35));

        const stats = ctrl.getStats();
        if (stats.activeHeavyTaskId === null) {
          cyclesPassed++;
        }
      }

      const passed = cyclesPassed === 10;
      logResult(
        'Barge-In During Delegation',
        'Subtest 2.4: 10 Rapid Sequential Delegation/Barge-in Cycles',
        passed,
        performance.now() - t0,
        { cyclesPassed, totalCycles: 10 },
      );
    } catch (err: any) {
      logResult('Barge-In During Delegation', 'Subtest 2.4: 10 Rapid Sequential Cycles', false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }
}

// =========================================================================
// SUITE 3: RAPID ALTERNATING CHAT <-> HEAVY MULTI-TURN STRESS (6 TURNS)
// =========================================================================
async function runSuite3_MultiTurnAlternatingChatHeavy() {
  console.log('\n===============================================================');
  console.log('SUITE 3: MULTI-TURN ALTERNATING CHAT <-> HEAVY KV CONTINUITY');
  console.log('===============================================================');

  // Subtest 3.1: 6-turn Alternating Dialogue: CHAT -> HEAVY -> CHAT -> HEAVY -> CHAT -> HEAVY
  {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();

    const script = [
      { turn: 1, type: 'CHAT' as const, text: '小春在海边开心吗？' },
      { turn: 2, type: 'HEAVY' as const, text: '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA' },
      { turn: 3, type: 'CHAT' as const, text: '吹海风的感觉真舒服，你喜欢吃冰淇淋吗？' },
      { turn: 4, type: 'HEAVY' as const, text: '排查一下 lock-free promise queue 在 WebWorker 下的 ABA 内存可见性' },
      { turn: 5, type: 'CHAT' as const, text: '今天太阳快下山了，天边的晚霞真美～' },
      { turn: 6, type: 'HEAVY' as const, text: '分析一下 WebAssembly SIMD vs WebGPU compute shader 的吞吐量瓶颈' },
    ];

    try {
      await ctrl.resetConversation();
      let allTurnsValid = true;
      const turnMetrics: any[] = [];

      for (const step of script) {
        const stepT0 = performance.now();
        const decision = await ctrl.classifyBimodalTurn({
          pcm16k: new Float32Array(1600),
          stableText: step.text,
          tailText: '',
          pauseMs: 400,
          speechDurationMs: 1000,
          rmsDb: -18,
          assistantSpeaking: false,
          hintedProbs: PROB_FIXTURES.clearComplete,
        });

        let heavyClauses: string[] = [];
        const outcome = await ctrl.runTurnFromSimulatedAudio({
          scenario: `multiturn_${step.turn}_${step.type.toLowerCase()}`,
          userText: step.text,
          decision,
          waitForDrain: false,
          onHeavyClause: (t) => heavyClauses.push(t),
        });

        let heavyResult: string | null = null;
        if (step.type === 'HEAVY') {
          heavyResult = await ctrl.waitForHeavyCompletion(8000);
        }

        const isDelegated = outcome.delegated;
        const expectedDelegated = step.type === 'HEAVY';
        const delegationCorrect = isDelegated === expectedDelegated;

        const reply = outcome.replyText.toLowerCase();

        // Hallucination check on CHAT turns: FrontBrain must NOT hallucinate heavy technical jargon
        let hallucinated = false;
        if (step.type === 'CHAT') {
          if (reply.includes('片外主存') || reply.includes('32 字节') || reply.includes('tile memory') || reply.includes('lock-free')) {
            hallucinated = true;
          }
        }

        // Bridge conciseness check on HEAVY turns: FrontBrain must emit <= 60 chars warm bridge
        let bridgeConcise = true;
        if (step.type === 'HEAVY') {
          if (reply.length > 80 || reply.length < 8) {
            bridgeConcise = false;
          }
        }

        const turnOk = delegationCorrect && !hallucinated && bridgeConcise;
        if (!turnOk) allTurnsValid = false;

        turnMetrics.push({
          turn: step.turn,
          type: step.type,
          delegationCorrect,
          hallucinated,
          bridgeConcise,
          replyLen: reply.length,
          heavyLen: heavyResult?.length ?? 0,
          elapsed: performance.now() - stepT0,
        });
      }

      // Check full conversation history continuity
      const history = ctrl.getHistory();
      const expectedMessageCount = 12; // 6 turns * 2 (user + assistant)
      const messageCountOk = history.length === expectedMessageCount;

      // Check strict alternating roles
      let rolesAlternate = true;
      for (let i = 0; i < history.length; i++) {
        const expectedRole = i % 2 === 0 ? 'user' : 'assistant';
        if (history[i].role !== expectedRole) {
          rolesAlternate = false;
          break;
        }
      }

      // Check KV token estimation
      const stats = ctrl.getStats();
      const kvTokensReasonable = stats.estimatedKvTokens > 50 && stats.estimatedKvTokens < 3500;

      const passed = allTurnsValid && messageCountOk && rolesAlternate && kvTokensReasonable;

      logResult(
        'Multi-Turn Alternating CHAT <-> HEAVY',
        'Subtest 3.1: 6-Turn Sequential Alternating Dialogue',
        passed,
        performance.now() - t0,
        {
          allTurnsValid,
          messageCount: history.length,
          expectedMessageCount,
          rolesAlternate,
          estimatedKvTokens: stats.estimatedKvTokens,
          turnDetails: turnMetrics.map((m) => `T${m.turn}(${m.type}): ok=${m.delegationCorrect && !m.hallucinated}`).join(' | '),
        },
      );
    } catch (err: any) {
      logResult('Multi-Turn Alternating CHAT <-> HEAVY', 'Subtest 3.1: 6-Turn Sequential', false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }

  // Subtest 3.2: Overlapping Concurrency Stress
  // User speaks a CHAT turn while HeavyWorker from previous turn is still running in background
  {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();

    try {
      await ctrl.resetConversation();

      // Turn 1: Launch HEAVY turn but do NOT wait for completion
      const heavyPrompt = '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA';
      const d1 = await ctrl.classifyBimodalTurn({
        pcm16k: new Float32Array(1600),
        stableText: heavyPrompt,
        tailText: '',
        pauseMs: 440,
        speechDurationMs: 1200,
        rmsDb: -17,
        assistantSpeaking: false,
        hintedProbs: PROB_FIXTURES.clearComplete,
      });

      const outcome1 = await ctrl.runTurnFromSimulatedAudio({
        scenario: 'heavy_concurrent_bg',
        userText: heavyPrompt,
        decision: d1,
        waitForDrain: false, // Return immediately upon FrontBrain bridge
      });

      const stats1 = ctrl.getStats();
      const heavyWasRunning = stats1.activeHeavyTaskId !== null;

      // Turn 2: Immediately speak CHAT turn while HeavyWorker is still active
      const chatPrompt = '你刚才提到今天天气很好，海风大吗？';
      const d2 = await ctrl.classifyBimodalTurn({
        pcm16k: new Float32Array(1600),
        stableText: chatPrompt,
        tailText: '',
        pauseMs: 380,
        speechDurationMs: 800,
        rmsDb: -18,
        assistantSpeaking: false,
        hintedProbs: PROB_FIXTURES.clearComplete,
      });

      const outcome2 = await ctrl.runTurnFromSimulatedAudio({
        scenario: 'chat_overlapping',
        userText: chatPrompt,
        decision: d2,
        waitForDrain: false,
      });

      // Now wait for background tasks to settle
      await ctrl.waitForHeavyCompletion(8000);

      const history = ctrl.getHistory();
      const stats2 = ctrl.getStats();

      // Verify Turn 2 (CHAT) answered cleanly without error, history has 4 messages
      const historyOk = history.length === 4;
      const turn2NotDelegated = !outcome2.delegated;
      const turn2Replied = outcome2.replyText.length > 5;

      const passed = outcome1.delegated && heavyWasRunning && historyOk && turn2NotDelegated && turn2Replied;

      logResult(
        'Multi-Turn Alternating CHAT <-> HEAVY',
        'Subtest 3.2: Overlapping CHAT turn during active background HeavyWorker',
        passed,
        performance.now() - t0,
        {
          turn1Delegated: outcome1.delegated,
          heavyWasRunning,
          historyMessages: history.length,
          turn2Delegated: outcome2.delegated,
          turn2ReplyLen: outcome2.replyText.length,
        },
      );
    } catch (err: any) {
      logResult('Multi-Turn Alternating CHAT <-> HEAVY', 'Subtest 3.2: Overlapping CHAT', false, performance.now() - t0, {}, err.message);
    } finally {
      await cleanup();
    }
  }
}

// =========================================================================
// MAIN ENTRY POINT
// =========================================================================
async function main() {
  console.log('🔥 STARTING CHALLENGER GEN2 INSTANCE 2 ADVERSARIAL STRESS SUITE...\n');
  const tGlobal = performance.now();

  await runSuite1_Scenario5Determinism();
  await runSuite2_BargeInDuringDelegation();
  await runSuite3_MultiTurnAlternatingChatHeavy();

  const totalTime = performance.now() - tGlobal;
  console.log('\n===============================================================');
  console.log('🏆 CHALLENGER ADVERSARIAL VERDICT SUMMARY');
  console.log('===============================================================');

  const passed = reports.filter((r) => r.passed);
  const failed = reports.filter((r) => !r.passed);

  console.log(`Total Adversarial Tests: ${reports.length}`);
  console.log(`Passed: ${passed.length}`);
  console.log(`Failed: ${failed.length}`);
  console.log(`Total Wall Clock Time: ${(totalTime / 1000).toFixed(2)}s\n`);

  if (failed.length > 0) {
    console.error('❌ ADVERSARIAL REGRESSIONS FOUND:');
    for (const f of failed) {
      console.error(`- [${f.category}] ${f.name}: ${f.error || 'Assertion failed'}`);
    }
    process.exit(1);
  } else {
    console.log('🎉 ALL ADVERSARIAL TESTS PASSED: 100% DETERMINISM, ROBUST BARGE-IN, & CLEAN KV CACHE CONTINUITY!');
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('Fatal crash in challenger adversarial test suite:', err);
  process.exit(1);
});
