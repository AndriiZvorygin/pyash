Fair enough — the `.py` paths and Python-flavored notation were a bad default. Here is the consolidated reference, revised so the implementation language is unambiguously Pyash and every code-shaped block is either neutral pseudocode or a labeled schema sketch. I have merged the main document and Addendum A into a single v0.2, since you are treating this as a living reference.

---

# Pyash Reference: Paired-Delta QRNG Detector + Token Interface

**Document status:** implementation reference, v0.2
**Scope:** a falsifiable pipeline that detects non-random structure in a quantum random stream and routes a calibrated deviation score into token generation (text or light output).
**Implementation language:** **Pyash.** Not Python, not any other host language. Every module in this document is a Pyash module. Any notation that looks like code below is **language-neutral pseudocode** or an **illustrative schema sketch**; it is not Python and is not meant to be transliterated literally.
**Epistemic contract:** this system is a *randomness-anomaly detector with a closed-loop readout*. It is not evidence of an entity by construction. A null result must be reportable without appeal to operator belief.

**Changelog v0.1 → v0.2**
- Removed all Python-style module paths and `.py` extensions; module layout is now extensionless and language-neutral.
- Replaced Python-flavored expressions with pseudocode notation.
- Added explicit statement that the target language is Pyash.
- Merged Addendum A (EMI covariates, OSF alignment) into the main body as §12–§20.
- Labeled YAML blocks as illustrative schema sketches, not a required serialization format.

---

## 1. System overview

```
[QRNG raw mode] --> [Paired-Delta extractor] --> [Detector net] --> [Calibration/gate] --> [Token bias]
      |                     |                          |                    |                  |
  audit log            block records              null-trained         null quantile      LM logits
```

Four separable modules. Each must be independently testable and independently replaceable. Do not fuse them.

---

## 2. Data model

Every QRNG call produces one block. Persist raw, never overwrite.

The following is an **illustrative schema sketch**, not a required file format. Use whatever serialization Pyash provides; the fields and their meanings are what matter.

```
BlockRecord:
  block_id:          uuid
  device_id:         string
  t_start_ns:        integer
  t_end_ns:          integer
  subject_bits:      bit sequence, length 150, raw, no debiasing
  control_bits:      bit sequence, length 150, same physical call
  diff_bits:         integer sequence, length 150, values in {−1, 0, +1}
  debiased_subject:  bit sequence, length 150, audit channel only
  condition:         one of {baseline, session, injection, placebo}
  session_id:        uuid or null
  env:               environment record (see §12.2)
  firmware_hash:     string
```

Keep `subject_bits` raw. **Debiasing can destroy a mean-bias signal.** The raw paired difference is the primary channel; the debiased stream is an audit channel only.

---

## 3. Paired-Delta extractor

Per block, compute:

- `diff_bits[i] = subject[i] − control[i]` → values in {−1, 0, +1}
- `mean_diff = sum(diff_bits) / 150`
- run lengths, autocorrelation at lags 1..16, spectral power (FFT on the ±1 sequence)

The extractor is deterministic and versioned. Any change to it invalidates prior calibration and requires a full re-run.

**Hardware audit (must pass before any session):** on a fresh null set, `mean_diff` must be consistent with 0 within its sampling error, and the debiased stream must pass a standard battery (monobit, runs, spectral). If the audit fails, stop — the hardware is biased and the paired difference is not a clean control.

---

## 4. Detector network

### 4.1 Input

Primary: `diff_bits` (150 steps, 1 channel). Optional: 2-channel input of `subject_bits` and `control_bits` for relational features. Do not feed `debiased_subject` to the primary detector.

### 4.2 Architecture (default: convolutional)

| Layer | Specification | Approx. parameters |
|---|---|---|
| Stem | 1-D convolution, 1 → 32 channels, kernel 5, ReLU | 160 |
| Temporal block ×2 | Dilated causal 1-D convolution, 32 → 32, kernel 3, dilation 1 then 2, ReLU, residual | ~6.2k |
| Pool | global mean concatenated with global max | 0 |
| Head | dense layer, 64 → 1 | 65 |

**Total ≈ 6.5k parameters.** This is the recommended default. It is deliberately small.

### 4.3 Architecture (alternative: transformer)

Only if the convolutional baseline fails injection tests.

| Layer | Specification |
|---|---|
| Embed | dense layer, 1 → 64, plus learned positional embedding (length 150) |
| Encoder ×2–3 | width 64, 4 heads, feed-forward width 128, dropout 0.1–0.3 |
| Pool | mean concatenated with max |
| Head | dense layer, 128 → 1 |

**Total ≈ 0.15–0.25M parameters.** Do not exceed 4 layers. Depth beyond that memorizes null noise.

### 4.4 Training protocol

**Null-only training.** Train exclusively on `condition = baseline` blocks. The detector learns the null distribution of the paired difference.

- Loss: negative log-likelihood of a calibrated density, or a one-class objective (reconstruction or energy-based). Do **not** train a binary classifier on session-versus-baseline; that confounds session-correlated artifacts with signal.
- Split: train / calibration / test null sets, disjoint **by time** (not by random shuffle). Time-disjoint splits catch drift.
- Minimum null training set: 50k blocks for training, 20k for calibration, 20k held out. Tail calibration below the 99.9th percentile requires either large N or an extreme-value fit; state which you used.
- Regularization: weight decay, early stopping on held-out null loss. Freeze architecture and hyperparameters before the first session.

---

## 5. Calibration and gate

1. Run the trained detector on the held-out null calibration set → score distribution S₀.
2. Fit an empirical CDF (or an EVT tail) → map any score z to u = F̂₀(z) in [0, 1].
3. Pre-register threshold τ (e.g., 0.99 or 0.999). Gate opens if and only if u > τ.
4. Report the empirical false-positive rate at τ on the test null set. If the FPR deviates from (1 − τ) by more than binomial error, the calibration is invalid.

**Gate behavior when closed:** token bias = 0. The language model runs unmodified. The system must be capable of producing a long stretch of unbiased output; that is the null behavior.

**Drift monitor:** re-run the null calibration weekly on freshly collected baseline blocks. A KS test between old and new null score distributions detects drift. If drift is detected, recalibrate before any session. Log every recalibration.

---

## 6. Token interface (Ouija loop)

Given a gate-open score u, map it to a bias over the next token.

**Pseudocode — letter mode (Ouija):**

```
given:
    u         : gate-open score in (0, 1)
    tau       : pre-registered threshold
    alpha     : pre-registered gain
    salience  : pre-registered vector over {A..Z, space}
    logits_LM : language-model logits for the next token

for each candidate token w in {A..Z, space}:
    bias[w] ← alpha × (u − tau) × salience[w]

logits' ← logits_LM + bias
next_token ← sample from softmax(logits')
```

`salience` is pre-registered (e.g., uniform over letters, or frequency-matched). `alpha` is pre-registered and fixed.

**Free-text mode:** apply bias along a single pre-registered steering direction in logit space, or as a scalar bias on a small salient-token set. Do not use a learned map from u to logits unless it was trained on null data with injected signals — otherwise it introduces uncalibrated structure.

**Light mode:** map u to PWM duty cycle on a fixed LED, with a dead zone below τ. Same gate logic.

**Interface invariants (required for learnability by any external agent):**
- Fixed block cadence (e.g., one QRNG call per 200 ms).
- Fixed, published mapping from u to output. No hidden smoothing, no adaptive gain.
- Bounded latency from block to output.
- Deterministic response to a given u and context.

Without these invariants, no external influence could learn the mapping, and the loop is not a control channel.

---

## 7. Pyash integration

All modules are Pyash modules. Module paths below are shown **extensionless** on purpose; use whatever extension Pyash's module system expects.

| Module | Pyash verb | Behavior |
|---|---|---|
| Null training | `sleep` | Nightly consolidation: retrain detector on accumulated baseline blocks, refit calibration, version the model, archive the old one. Never train on session blocks. |
| Adversarial validation | `nightmare` | Red-team the pipeline before any session: inject known structured deviations at varying strength; shuffle subject/control to verify the gate closes; run placebo sessions (operator present, no claim) and verify FPR matches τ; test synthetic drift. A pipeline that fails `nightmare` is not run. |
| Pre-registration / acceptance | criterion-based fact-checking | Encode the pre-registration checklist (§9) as executable criteria. Every run must evaluate all criteria before output is reported. A run that violates a criterion is labeled `invalid`, not `null`. |

Suggested file layout (extensionless):

```
psi/
  qrng/source
  qrng/paired_delta
  detector/model
  detector/train
  detector/calibrate
  interface/ouija
  harness/run_session
  emi/classifier
  emi/residualize
  emi/audit
  registrations/
  logs/
```

---

## 8. Test plan (acceptance criteria)

All must pass before a session is considered valid.

1. **Injection recovery.** Synthetic structured deviations injected into control streams at effect sizes bracketing the claimed range must be detected at the pre-registered rate. If the detector cannot recover a known injection, it cannot detect an unknown one.
2. **Null FPR.** On held-out null, gate-open rate must match (1 − τ) within binomial error.
3. **Placebo.** Operator present, no target claim, same cadence: gate-open rate must match null FPR. This is the critical control for operator-correlated artifacts.
4. **Drift.** Null score distribution stationary across the session window; KS test above threshold.
5. **Hardware audit.** Debias / monobit / runs pass on null; `mean_diff` consistent with 0.
6. **Interface determinism.** Same u and context → same output distribution, verified by replay.
7. **Shuffle test.** Randomly pairing subject blocks with control blocks from other calls must not increase gate-open rate.

Plus the EMI criteria in §16.

---

## 9. Pre-registration checklist (immutable per campaign)

- Block size, cadence, and number of blocks per session.
- Detector architecture, seed, and hyperparameters.
- Null training set size and time window.
- Calibration method (empirical vs. EVT) and τ.
- Number of statistical tests and multiple-comparison correction.
- Scoring rubric for any text output, fixed before target selection.
- Stopping rule (fixed N, not optional stopping).
- Definition of `invalid` run vs. `null` run vs. `positive` run.
- Data-sharing and archiving plan.

Any deviation from the registration marks the run `exploratory`, and it cannot be reported as confirmatory.

---

## 10. Known limitations and open decisions

- **Signal type ambiguity.** The pipeline is most sensitive to mean bias and short-range autocorrelation. If the claimed effect is purely relational (cross-device), a single-device pipeline will under-detect; cross-device synchrony requires a second module and a shared clock.
- **Raw vs. debiased.** Debiasing destroys mean-bias signals. Keep both channels; primary detector on raw paired difference, debiased as audit. Document this trade-off explicitly.
- **Tail calibration.** At τ = 0.999, the empirical CDF needs large N; otherwise use EVT and state the fit. Do not silently extrapolate.
- **Conv vs. transformer.** Default to the convolutional model. Move to the transformer only if injection tests demand longer-range modeling; record the decision.
- **Latency vs. cadence.** Faster cadence gives more blocks but may exceed QRNG or interface latency. Fix cadence before pre-registration.
- **Online adaptation.** Not included. Any adaptive gain or online learning breaks the fixed-mapping invariant and must be a separate, pre-registered campaign.
- **Residualization can absorb signal.** See §18.
- **EMI classifier coverage is bounded.** See §18.
- **Single-device assumption.** See §18.

---

## 11. Reporting contract

Every run emits: block records, model version hash, calibration snapshot hash, pre-registration hash, gate-open count, FPR estimate, `nightmare` results, drift status, EMI exclusion rate, residualization R² per primary feature, EMI classifier hash, and a run label in {`invalid`, `null`, `positive`, `exploratory`}.

A `positive` label requires all §8 criteria **and** all §16 criteria to pass, and the pre-registered test statistic to exceed threshold after correction. A run that passes §8 but fails §16 is `invalid`, not `null`. Anything else is `null` or `invalid`. The report must be generated without reference to operator expectation.

---

# Part II — EMI Covariates and OSF Protocol Alignment

**Applies to:** §2, §4, §5, §8, §10.
**Status:** required for any campaign that claims to rule out mundane EMI as the source of a gate-open event.

---

## 12. OSF protocol alignment and data-model additions

### 12.1 OSF "Modulated Internal States" registration

The implementation tracks the OSF Paired-Delta pilot registration. Features that matter here:

- **Single USB QRNG in raw sample mode**, with an automated hardware audit before each session.
- **Environmental logging:** EMF meter, magnetometer, temperature/humidity sensor, sampled alongside each QRNG block.
- **Per-device baselines.** For a single-device Paired-Delta arm, the equivalent of the cross-device per-device baseline is a per-device null score distribution, calibrated before the campaign.
- **Multiple deviation metrics** (Mean, Autocorrelation, FFT, Paired-Delta difference) are a battery, not alternatives. Pre-register all and correct for multiple comparisons.
- **Stream-specific vs. common-mode disturbances.** The pilot found equal-strength common-mode disturbances produce little systematic displacement of the paired difference, while stream-specific and unequal disturbances remain detectable. The EMI model must preserve this property.

### 12.2 Environment record (amends §2)

Illustrative schema sketch:

```
EnvRecord:
  temp_c:           float
  supply_mv:        float
  uptime_s:         integer
  emf_v_per_m:      float      # EMF meter, same clock as QRNG
  mag_ut:           float      # magnetometer, same clock
  hum_pct:          float
  mains_phase_deg:  float      # optional: zero-crossing phase of local mains
  emi_event_flags:  bit sequence, produced by the frozen classifier (§14)
```

Logging must be **synchronized to the QRNG block clock**, not to wall time. If an environmental sensor samples more slowly than the block rate, upsample by zero-order hold and record the original sample timestamps.

---

## 13. EMI residualization (amends §5)

The detector score must be computed on the **residual** of the paired-difference summary features after removing variance explained by the EMI covariates. Otherwise a block that opens the gate because a refrigerator compressor started is indistinguishable from a block that opens the gate because of the condition under test.

Procedure, per campaign, before the first session:

1. Collect the null training set with full environment records logged.
2. Fit a **linear or low-order nonlinear regression** of each paired-difference summary feature (mean, autocorrelation lags, spectral band powers) on the EMI covariates. Keep the model simple and auditable — ordinary least squares or a small ridge regression. Do not use a deep model here; you need interpretable coefficients.
3. Report R² per feature and the coefficient table. If R² is high for a feature (e.g., mean difference explained by EMF magnitude), that feature is not usable as a primary detector channel until residualization is validated.
4. **Freeze the residualization model** before the first session. Any refit invalidates the calibration and requires a re-run.
5. At inference, compute the residual score and feed *that* to the detector. The detector is trained on residuals, not raw features.

**Invariant to check:** residualization must not absorb a stream-specific deviation. Because EMI covariates are common-mode (affecting both Subject and Paired Control), the paired-difference residual should retain stream-specific structure. Verify this in the `nightmare` EMI injection test (§16.2).

---

## 14. EMI event gating (amends §4)

A frozen EMI classifier sits **before** the detector. It consumes spectral features from the **environmental sensors** (not from the QRNG stream) and emits `emi_event_flags`.

- **Training data:** labeled segments of known EMI events — lights on/off, appliance switching, HVAC cycles, USB enumeration transients. Use spectral features: mains harmonics (50/60 Hz and multiples), switching-supply bands (20–100 kHz), transient envelope shape.
- **Frozen before campaign.** Trained once on the campaign's physical environment, then frozen. Not adapted during the campaign.
- **Gate behavior.** If a known EMI event is flagged in the current block, the block is marked `emi_contaminated` and **excluded from the detector's evidence for that block**. It is not deleted from the log; it is logged and excluded from scoring.
- **Reporting.** Report the fraction of blocks excluded per session. A session where more than a pre-registered fraction (e.g., 10%) is excluded is labeled `invalid`, not `null`, because the exclusion rate itself may be condition-correlated.

Do **not** implement this as an adapter on the detector. The classifier is a separate, frozen module with its own training set and its own audit. This keeps the detector's null calibration clean and the exclusion decision auditable.

---

## 15. Calibration additions (amends §5)

- Calibrate the null score distribution **on residual scores after EMI exclusion**, not on raw scores. The empirical CDF or EVT fit must be computed on the same residualization and exclusion pipeline that will be used at inference.
- Report the **exclusion rate** and the **residualization R²** alongside the FPR. A pipeline with a high exclusion rate or high R² on a primary feature is fragile and must be flagged in the report.
- The drift monitor must also monitor the **EMI covariate distribution**. If the environmental distribution shifts (new appliance, moved desk), the residualization model may be stale; recalibrate residualization first, then the gate.

---

## 16. Test plan additions (amends §8)

All must pass before a session is valid.

1. **EMI rejection test.** Collect a null set with deliberate EMI events (lights, appliance switching) at varying strengths. Gate-open rate must not increase relative to clean null. If it does, residualization or the EMI classifier is insufficient.
2. **EMI injection test.** Inject a known stream-specific deviation **during** an EMI event. The detector must still recover the injection at the pre-registered rate. This verifies residualization does not absorb the signal.
3. **Exclusion-rate stability.** The fraction of blocks excluded by the EMI classifier must be stable across the session and uncorrelated with the condition label. Report a binomial test.
4. **Residualization invariance.** Coefficients must not be fit on session data. Verify by hash and by re-running the fit on a held-out null set and checking coefficient stability.
5. **OSF field parity.** Every OSF-required field (EMF, magnetometer, temperature, humidity, per-device baseline) must be logged for every block. A missing field marks the run `invalid`.

---

## 17. Pyash integration additions (amends §7)

| Module | Pyash verb | Behavior |
|---|---|---|
| EMI classifier training | `sleep` | Nightly consolidation of labeled EMI segments; refit only on baseline-environment data, never on session data. |
| Residualization fit | `sleep` | Per-campaign, before first session; freeze and hash. |
| EMI rejection test | `nightmare` | Inject EMI events and stream-specific deviations simultaneously; verify gate behavior and signal recovery. |
| OSF field parity check | criterion-based fact-checking | Every block must have all OSF-required fields; missing field → `invalid`. |

File-layout additions (extensionless):

```
psi/
  emi/classifier
  emi/residualize
  emi/audit
  registrations/osf_fields
```

---

## 18. Limitations additions (amends §10)

- **Residualization can absorb signal.** If a stream-specific deviation happens to correlate with an EMI covariate (e.g., the condition is run at a time of day when mains load is different), residualization removes part of the signal. This is why the `nightmare` EMI injection test (§16.2) is mandatory.
- **EMI classifier coverage is bounded.** The classifier only flags sources it was trained on. Novel sources (a new appliance, a neighbor's device) are not flagged and will leak into the detector. The drift monitor must watch for unexplained variance in the covariates; a sustained shift is grounds for recalibration, not for ignoring.
- **Single-device assumption.** This document assumes the single-call Paired-Delta configuration. If a cross-device arm is added later, residualization must be per-device, and the coincidence test must be calibrated at the spacing actually used.
- **No adapters on the detector.** The document explicitly does not use low-rank adapters on the detector. If a future version upgrades the detector to a pretrained time-series backbone, adapters may be revisited — but only with a training set large enough to avoid the short-series degradation trap, and only with the same frozen-classifier and residualization discipline.

---

## 19. Reporting additions (amends §11)

Every run report must additionally include:

- Exclusion rate per session, with a binomial test against the pre-registered fraction.
- Residualization R² per primary feature, and the frozen model hash.
- EMI classifier version hash and training-set hash.
- Pass/fail on the EMI rejection and EMI injection tests.
- Any covariate distribution drift detected during the session.

---

## 20. Notation conventions for future edits

To keep this document from drifting back toward a host language:

- Module paths are shown **extensionless**; Pyash's module system decides the extension.
- Code-shaped blocks are either **pseudocode** (procedural, no host syntax) or **schema sketches** (field/meaning pairs). Neither is intended to be copied as literal source.
- Mathematical notation (u, τ, R², F̂₀, etc.) is standard and language-independent.
- Any future contributor adding examples should use the same conventions. If a contributor is unsure of Pyash syntax, they should write pseudocode rather than guess at a host language.
