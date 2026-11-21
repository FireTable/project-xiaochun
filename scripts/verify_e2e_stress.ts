/**
 * scripts/verify_e2e_stress.ts
 *
 * Empirical Stress & Adversarial Verification Harness for Project-XiaoChun Live Studio E2E Tests:
 * 1. Scenario 5 Determinism: 10 consecutive executions of `heavy_delegate_amend`.
 * 2. Concurrency: 5 simultaneous controllers running parallel E2E scenarios.
 * 3. Burst Intent Routing: 200 concurrent predictions under high load.
 * 4. Concurrent TTS Routing & Race Conditions: Parallel syntheses and multi-thread fallback race.
 * 5. Lifecycle, Resource Cleanup & Memory Leak: 50 cycles of instantiate -> run -> cancel/cleanup.
 */

import { executeVerificationScenario } from '@/live/studio/scenarioHarness';
import { StudioTtsRouter, DEFAULT_ONLINE_VOICE } from '@/live/studio/ttsRouter';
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

interface TestResult {
  suite: string;
  test: string;
  passed: boolean;
  durationMs: number;
  details?: string;
  error?: string;
}

const results: TestResult[] = [];

function record(suite: string, test: string, passed: boolean, durationMs: number, details?: string, error?: string) {
  results.push({ suite, test, passed, durationMs, details, error });
  const status = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`[${status}] [${suite}] ${test} (${durationMs.toFixed(1)}ms)${details ? ` - ${details}` : ''}${error ? ` ERROR: ${error}` : ''}`);
}

async function runScenario5DeterminismStress() {
  console.log('\n======================================================');
  console.log('1. STRESS: Scenario 5 Determinism (10 Consecutive Runs)');
  console.log('======================================================');

  const latencies: number[] = [];
  const bridgeLatencies: number[] = [];

  for (let i = 1; i <= 10; i++) {
    const t0 = performance.now();
    const { ctrl, cleanup } = buildE2ETestController();
    try {
      const res = await executeVerificationScenario('heavy_delegate_amend', ctrl);
      const duration = performance.now() - t0;
      latencies.push(duration);

      const allOk = res.passed && res.assertions.every((a) => a.ok);
      const bridgeAssert = res.assertions.find((a) => a.label.includes('bridge'));
      const bridgeMatch = bridgeAssert?.detail?.match(/bridgeLatency=(\d+)ms/);
      const bridgeLatency = bridgeMatch ? parseInt(bridgeMatch[1], 10) : -1;
      bridgeLatencies.push(bridgeLatency);

      const amendAssert = res.assertions.find((a) => a.label.includes('amendment'));
      const amendOk = amendAssert?.ok && amendAssert?.detail?.includes('amendAccepted=true');

      const frontReply = res.telemetry?.replyPreview ?? '';
      const noHallucination = !frontReply.includes('片外主存') && !frontReply.includes('32 字节');

      const pass = allOk && amendOk && noHallucination && bridgeLatency >= 0 && bridgeLatency < 900;

      record(
        'Scenario 5 Determinism',
        `Run ${i}/10`,
        pass,
        duration,
        `bridgeLatency=${bridgeLatency}ms, amendOk=${amendOk}, noHallucination=${noHallucination}`,
        res.error
      );
    } catch (err: any) {
      record('Scenario 5 Determinism', `Run ${i}/10`, false, performance.now() - t0, undefined, err.message);
    } finally {
      await cleanup();
    }
  }

  const avgLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;
  const minLatency = Math.min(...latencies);
  const maxLatency = Math.max(...latencies);
  const avgBridge = bridgeLatencies.reduce((a, b) => a + b, 0) / bridgeLatencies.length;

  console.log(`-- Scenario 5 Stats: Avg = ${avgLatency.toFixed(1)}ms [Min=${minLatency.toFixed(1)}ms, Max=${maxLatency.toFixed(1)}ms], Avg Bridge Latency = ${avgBridge.toFixed(1)}ms`);
}

async function runConcurrentControllersStress() {
  console.log('\n======================================================');
  console.log('2. STRESS: 5 Concurrent Controllers (Parallel Execution)');
  console.log('======================================================');

  const t0 = performance.now();
  const instances = Array.from({ length: 5 }, () => buildE2ETestController());

  try {
    const promises = instances.map(async ({ ctrl }, index) => {
      const start = performance.now();
      const isHeavy = index % 2 === 1;
      const text = isHeavy ? HEAVY_CORPUS.mandarin[index % HEAVY_CORPUS.mandarin.length] : CHAT_CORPUS.mandarin[index % CHAT_CORPUS.mandarin.length];

      const decision = await ctrl.classifyBimodalTurn({
        pcm16k: new Float32Array(1600),
        stableText: text,
        tailText: '',
        pauseMs: 380,
        speechDurationMs: 900,
        rmsDb: -18,
        assistantSpeaking: false,
        hintedProbs: PROB_FIXTURES.clearComplete,
      });

      const outcome = await ctrl.runTurnFromSimulatedAudio({
        scenario: `concurrent_worker_${index}`,
        userText: text,
        decision,
        waitForDrain: false,
      });

      const stats = ctrl.getStats();
      return {
        index,
        isHeavy,
        outcome,
        stats,
        elapsed: performance.now() - start,
      };
    });

    const executionResults = await Promise.all(promises);

    for (const r of executionResults) {
      const correctDelegation = r.outcome.delegated === r.isHeavy;
      const statsMatch = r.stats.historyMessageCount === 2;
      record(
        'Concurrent Controllers',
        `Controller ${r.index} (${r.isHeavy ? 'HEAVY' : 'CHAT'})`,
        correctDelegation && statsMatch,
        r.elapsed,
        `delegated=${r.outcome.delegated}, historyMessages=${r.stats.historyMessageCount}`
      );
    }
  } catch (err: any) {
    record('Concurrent Controllers', 'Parallel Execution', false, performance.now() - t0, undefined, err.message);
  } finally {
    await Promise.all(instances.map((i) => i.cleanup()));
  }
}

async function runBurstIntentRouterStress() {
  console.log('\n======================================================');
  console.log('3. STRESS: Burst Intent Router (200 Concurrent Predictions)');
  console.log('======================================================');

  const router = new MockIntentRouterClient();
  await router.init();

  const queries = [
    ...CHAT_CORPUS.mandarin,
    ...CHAT_CORPUS.english,
    ...CHAT_CORPUS.codeSwitching,
    ...HEAVY_CORPUS.mandarin,
    ...HEAVY_CORPUS.english,
    ...HEAVY_CORPUS.codeSwitching,
  ];

  const t0 = performance.now();
  const tasks = Array.from({ length: 200 }, (_, i) => {
    const q = queries[i % queries.length];
    return router.predict(q);
  });

  try {
    const preds = await Promise.all(tasks);
    const elapsed = performance.now() - t0;
    const allValid = preds.every((p) => p.intent === 'CHAT' || p.intent === 'HEAVY');
    const allFast = preds.every((p) => p.latencyMs < 10);
    const avgLatency = preds.reduce((acc, p) => acc + p.latencyMs, 0) / preds.length;

    record(
      'Burst Intent Router',
      '200 Concurrent Predictions',
      allValid && allFast,
      elapsed,
      `avgLatency=${avgLatency.toFixed(2)}ms, allFast=${allFast}, throughput=${((200 / elapsed) * 1000).toFixed(0)} req/s`
    );
  } catch (err: any) {
    record('Burst Intent Router', '200 Concurrent Predictions', false, performance.now() - t0, undefined, err.message);
  }
}

async function runConcurrentTtsRoutingStress() {
  console.log('\n======================================================');
  console.log('4. STRESS: Concurrent TTS Routing & Race Fallback');
  console.log('======================================================');

  // Test A: 30 parallel requests in Auto mode
  const ttsRouter = new StudioTtsRouter();
  try {
    let edgeCallCount = 0;
    (ttsRouter.edge as any).synthesize = async (req: any) => {
      edgeCallCount++;
      return {
        pcm24k: new Float32Array(2400),
        sampleRate: 24000,
        durationMs: 100,
        ttfaMs: 290,
        engine: 'edge-warm' as const,
        warmHit: true,
      };
    };

    const t0 = performance.now();
    const synthTasks = Array.from({ length: 30 }, (_, i) =>
      ttsRouter.synthesize({ text: `Test speech utterance number ${i} 小春你好` })
    );

    const synthResults = await Promise.all(synthTasks);
    const elapsed = performance.now() - t0;
    const allEdge = synthResults.every((r) => r.engine === 'edge-warm');
    const kokoroUntouched = !ttsRouter.kokoro.isReady();

    record(
      'Concurrent TTS Routing',
      '30 Parallel Syntheses (Auto mode)',
      allEdge && kokoroUntouched && edgeCallCount === 30,
      elapsed,
      `edgeCalls=${edgeCallCount}, kokoroReady=${ttsRouter.kokoro.isReady()}`
    );
  } finally {
    ttsRouter.dispose();
  }

  // Test B: 20 parallel requests with Edge failing simultaneously -> test Kokoro lazy-init race
  const fallbackRouter = new StudioTtsRouter();
  try {
    let kokoroInitCalls = 0;
    (fallbackRouter.edge as any).synthesize = async () => {
      throw new Error('Edge 503 Service Unavailable');
    };

    (fallbackRouter.kokoro as any).init = async () => {
      kokoroInitCalls++;
      await new Promise((r) => setTimeout(r, 15)); // simulate init delay
      (fallbackRouter.kokoro as any)._ready = true;
    };
    (fallbackRouter.kokoro as any).isReady = () => Boolean((fallbackRouter.kokoro as any)._ready);
    (fallbackRouter.kokoro as any).synthesize = async () => {
      if (!fallbackRouter.kokoro.isReady()) {
        await fallbackRouter.kokoro.init();
      }
      return {
        pcm24k: new Float32Array(2400),
        sampleRate: 24000,
        durationMs: 100,
        ttfaMs: 750,
        engine: 'kokoro-local' as const,
      };
    };

    const t0 = performance.now();
    const fallbackTasks = Array.from({ length: 20 }, (_, i) =>
      fallbackRouter.synthesize({ text: `Fallback utterance ${i}` })
    );

    const fallbackResults = await Promise.all(fallbackTasks);
    const elapsed = performance.now() - t0;
    const allKokoro = fallbackResults.every((r) => r.engine === 'kokoro-local');

    record(
      'Concurrent TTS Routing',
      '20 Parallel Fallbacks to Lazy Kokoro',
      allKokoro,
      elapsed,
      `allKokoro=${allKokoro}, kokoroInitCalls=${kokoroInitCalls}`
    );
  } finally {
    fallbackRouter.dispose();
  }
}

async function runResourceCleanupAndMemoryLeakStress() {
  console.log('\n======================================================');
  console.log('5. STRESS: Resource Cleanup & Memory Leak (50 Cycles)');
  console.log('======================================================');

  if (global.gc) {
    global.gc();
  }

  const initialMem = process.memoryUsage();
  console.log(`-- Initial Heap Used: ${(initialMem.heapUsed / 1024 / 1024).toFixed(2)} MB`);

  const t0 = performance.now();
  let cancelledMidFlightCount = 0;

  for (let cycle = 1; cycle <= 50; cycle++) {
    const { ctrl, cleanup } = buildE2ETestController();

    // Alternate: normal turn vs cancelled turn
    const isHeavy = cycle % 3 === 0;
    const isCancelled = cycle % 5 === 0;
    const text = isHeavy ? HEAVY_CORPUS.mandarin[0] : CHAT_CORPUS.mandarin[0];

    const decision = await ctrl.classifyBimodalTurn({
      pcm16k: new Float32Array(1600),
      stableText: text,
      tailText: '',
      pauseMs: 350,
      speechDurationMs: 800,
      rmsDb: -18,
      assistantSpeaking: false,
      hintedProbs: PROB_FIXTURES.clearComplete,
    });

    if (isCancelled) {
      cancelledMidFlightCount++;
      // Launch turn without waiting, immediately abort and clean up
      ctrl.runTurnFromSimulatedAudio({
        scenario: `cancelled_cycle_${cycle}`,
        userText: text,
        decision,
        waitForDrain: false,
      });
      await ctrl.resetConversation();
    } else {
      await ctrl.runTurnFromSimulatedAudio({
        scenario: `clean_cycle_${cycle}`,
        userText: text,
        decision,
        waitForDrain: false,
      });
    }

    await cleanup();
  }

  const elapsed = performance.now() - t0;

  if (global.gc) {
    global.gc();
  }

  const finalMem = process.memoryUsage();
  const heapDeltaMB = (finalMem.heapUsed - initialMem.heapUsed) / 1024 / 1024;
  console.log(`-- Final Heap Used: ${(finalMem.heapUsed / 1024 / 1024).toFixed(2)} MB (Delta: ${heapDeltaMB.toFixed(2)} MB)`);

  // A memory leak would accumulate tens of MBs across 50 controllers
  const noSevereLeak = heapDeltaMB < 30; // Threshold 30MB
  record(
    'Resource Cleanup & Leak',
    '50 Cycles Instantiate -> Run -> Cleanup',
    noSevereLeak,
    elapsed,
    `heapDelta=${heapDeltaMB.toFixed(2)} MB, cancelledCount=${cancelledMidFlightCount}`
  );
}

async function runRapidMidFlightAmendmentsStress() {
  console.log('\n======================================================');
  console.log('6. STRESS: Rapid Sequential Mid-Flight Amendments');
  console.log('======================================================');

  const { ctrl, cleanup } = buildE2ETestController();
  const t0 = performance.now();

  try {
    await ctrl.resetConversation();

    const prompt = '帮我查一下 / deeply analyze why iOS TBDR WebGPU drops frames when we use RGBA16F 4x MSAA';
    const decision = await ctrl.classifyBimodalTurn({
      pcm16k: new Float32Array(1600),
      stableText: prompt,
      tailText: '',
      pauseMs: 440,
      speechDurationMs: 1250,
      rmsDb: -17,
      assistantSpeaking: false,
      hintedProbs: PROB_FIXTURES.clearComplete,
    });

    const acceptedList: boolean[] = [];

    const outcomePromise = ctrl.runTurnFromSimulatedAudio({
      scenario: 'rapid_amend_stress',
      userText: prompt,
      decision,
      waitForDrain: false,
      onDelegateStarted: () => {
        // Send 4 rapid amendments sequentially
        acceptedList.push(ctrl.orchestrator.amendActiveHeavyTask('尤其是开启 bloom 的时候'));
        setTimeout(() => {
          acceptedList.push(ctrl.orchestrator.amendActiveHeavyTask('还有在 iPhone 15 Pro 上测试'));
        }, 10);
        setTimeout(() => {
          acceptedList.push(ctrl.orchestrator.amendActiveHeavyTask('再加上 120Hz ProMotion 刷新率'));
        }, 20);
        setTimeout(() => {
          acceptedList.push(ctrl.orchestrator.amendActiveHeavyTask('以及低电量模式'));
        }, 30);
      },
    });

    const outcome = await outcomePromise;
    const commentary = await ctrl.waitForHeavyCompletion(8000);
    const elapsed = performance.now() - t0;

    const allAccepted = acceptedList.length > 0 && acceptedList.every(Boolean);
    const hasCommentary = Boolean(commentary && commentary.length > 30);

    record(
      'Rapid Amendments',
      '4 Rapid Sequential Amendments during Heavy Task',
      outcome.delegated && allAccepted && hasCommentary,
      elapsed,
      `acceptedCount=${acceptedList.filter(Boolean).length}/4, commentaryLen=${commentary?.length ?? 0}`
    );
  } catch (err: any) {
    record('Rapid Amendments', '4 Rapid Sequential Amendments', false, performance.now() - t0, undefined, err.message);
  } finally {
    await cleanup();
  }
}

async function main() {
  console.log('🚀 Starting Challenger 2 Comprehensive Stress Harness...\n');
  const tStart = performance.now();

  await runScenario5DeterminismStress();
  await runConcurrentControllersStress();
  await runBurstIntentRouterStress();
  await runConcurrentTtsRoutingStress();
  await runResourceCleanupAndMemoryLeakStress();
  await runRapidMidFlightAmendmentsStress();

  const totalDuration = performance.now() - tStart;
  console.log('\n======================================================');
  console.log('📊 CHALLENGER 2 STRESS HARNESS SUMMARY');
  console.log('======================================================');

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;

  console.log(`Total Stress Tests: ${results.length}`);
  console.log(`Passed: ${passedCount}`);
  console.log(`Failed: ${failedCount}`);
  console.log(`Total Time: ${(totalDuration / 1000).toFixed(2)}s`);

  if (failedCount > 0) {
    console.error('\n❌ FAILED TESTS:');
    for (const r of results.filter((r) => !r.passed)) {
      console.error(`- [${r.suite}] ${r.test}: ${r.error || r.details || 'Assertion failed'}`);
    }
    process.exit(1);
  } else {
    console.log('\n🎉 ALL CHALLENGE STRESS TESTS PASSED WITH 100% SUCCESS!');
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('Unhandled harness exception:', err);
  process.exit(1);
});
