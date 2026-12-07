#!/usr/bin/env node
/**
 * calibrate-scorer.mjs
 * Evaluates the daily-curator rule engine + 5-dimension rubric scorer against
 * the external 40-sample calibration benchmark (20 high-caliber independent essays
 * + 20 SEO-farm / low-quality / short-post samples) in data/calibration-set.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateRuleFilter } from '../workers/daily-curator/src/filters.ts';
import {
  classifyScoreTier,
  heuristicScoreArticle,
  REVIEW_BAND_MIN_SCORE,
  STRICT_SCORE_THRESHOLD,
} from '../workers/daily-curator/src/scorer.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DATASET_PATH = path.join(ROOT, 'data', 'calibration-set.json');

export function runCalibration() {
  const dataset = JSON.parse(fs.readFileSync(DATASET_PATH, 'utf8'));
  const samples = dataset.samples || [];

  let ruleTP = 0;
  let ruleFP = 0;
  let ruleTN = 0;
  let ruleFN = 0;

  let rubricTP = 0;
  let rubricFP = 0;
  let rubricTN = 0;
  let rubricFN = 0;
  let manualReviewCount = 0;

  const details = [];

  for (const s of samples) {
    const rule = evaluateRuleFilter(s);
    const scored = heuristicScoreArticle(s);
    const isPositive = s.expected === 'pass';
    const decisionTier = rule.pass
      ? classifyScoreTier(scored.score, STRICT_SCORE_THRESHOLD, REVIEW_BAND_MIN_SCORE)
      : 'reject';
    const predictedPass = decisionTier === 'auto_admit';
    if (decisionTier === 'manual_review') manualReviewCount += 1;

    if (isPositive && rule.pass) ruleTP += 1;
    else if (!isPositive && rule.pass) ruleFP += 1;
    else if (!isPositive && !rule.pass) ruleTN += 1;
    else if (isPositive && !rule.pass) ruleFN += 1;

    if (isPositive && predictedPass) rubricTP += 1;
    else if (!isPositive && predictedPass) rubricFP += 1;
    else if (!isPositive && !predictedPass) rubricTN += 1;
    else if (isPositive && !predictedPass) rubricFN += 1;

    details.push({
      id: s.id,
      expected: s.expected,
      domain: s.domain,
      rulePass: rule.pass,
      ruleReasons: rule.reasons,
      score: scored.score,
      decisionTier,
      predictedPass,
    });
  }

  const totalPos = rubricTP + rubricFN;
  const totalNeg = rubricTN + rubricFP;
  const recall = totalPos ? rubricTP / totalPos : 0;
  const fpr = totalNeg ? rubricFP / totalNeg : 0;
  const precision = rubricTP + rubricFP ? rubricTP / (rubricTP + rubricFP) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;

  return {
    total: samples.length,
    positives: totalPos,
    negatives: totalNeg,
    ruleStage: {
      tp: ruleTP,
      fp: ruleFP,
      tn: ruleTN,
      fn: ruleFN,
      recall: ruleTP / Math.max(1, ruleTP + ruleFN),
      fpr: ruleFP / Math.max(1, ruleFP + ruleTN),
    },
    rubricStage: {
      threshold: STRICT_SCORE_THRESHOLD,
      reviewMinThreshold: REVIEW_BAND_MIN_SCORE,
      manualReviewCount,
      tp: rubricTP,
      fp: rubricFP,
      tn: rubricTN,
      fn: rubricFN,
      precision,
      recall,
      fpr,
      f1,
    },
    details,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const res = runCalibration();
  console.log('=== Calibration Benchmark Report (data/calibration-set.json) ===');
  console.log(`Total samples: ${res.total} (${res.positives} high-caliber independent, ${res.negatives} SEO/low-quality)`);
  console.log(
    `Stage 1 (Rule Filter):  TP=${res.ruleStage.tp} FN=${res.ruleStage.fn} TN=${res.ruleStage.tn} FP=${res.ruleStage.fp} | Recall=${(res.ruleStage.recall * 100).toFixed(1)}% | FPR=${(res.ruleStage.fpr * 100).toFixed(1)}%`
  );
  console.log(
    `Stage 2 (Auto-Admit >${res.rubricStage.threshold.toFixed(1)}, Review ${res.rubricStage.reviewMinThreshold.toFixed(1)}–${res.rubricStage.threshold.toFixed(1)} [${res.rubricStage.manualReviewCount}]): TP=${res.rubricStage.tp} FN=${res.rubricStage.fn} TN=${res.rubricStage.tn} FP=${res.rubricStage.fp} | Precision=${(res.rubricStage.precision * 100).toFixed(1)}% | Recall=${(res.rubricStage.recall * 100).toFixed(1)}% | FPR=${(res.rubricStage.fpr * 100).toFixed(1)}% | F1=${(res.rubricStage.f1 * 100).toFixed(1)}%`
  );
  const misses = res.details.filter((d) => (d.expected === 'pass') !== d.predictedPass);
  if (misses.length > 0) {
    console.log('\nMisclassified samples:');
    for (const m of misses) {
      console.log(`  - ${m.id} expected=${m.expected} score=${m.score} tier=${m.decisionTier} rulePass=${m.rulePass} (${m.ruleReasons.join(',')})`);
    }
  }
}
