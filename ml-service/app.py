"""
PayFlow ML risk-scoring service (Flask).
  GET  /health
  POST /score   { "features": {...} }  or flat raw fields
Run: python app.py   (PORT env, default 8001)
Trains on first boot if model.pkl is missing.
"""
import os, pickle, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from flask import Flask, jsonify, request
from features import FEATURES, build_features, heuristic_risk, risk_level

HERE = os.path.dirname(os.path.abspath(__file__))
app = Flask(__name__)
bundle = None

def load_model():
    global bundle
    path = os.path.join(HERE, "model.pkl")
    if not os.path.exists(path):
        print("model.pkl not found — training a fresh model...")
        import subprocess; subprocess.run([sys.executable, os.path.join(HERE, "train.py")], check=False)
    try:
        with open(path, "rb") as fh: bundle = pickle.load(fh)
        print(f"Loaded {bundle.get('model_name')} ({bundle.get('model_version')})")
    except Exception as e:
        print(f"Could not load model ({e}); falling back to heuristics.")

@app.get("/health")
def health():
    return jsonify(ok=True, service="payflow-ml", model_loaded=bundle is not None,
                   model=bundle.get("model_name") if bundle else None,
                   model_version=bundle.get("model_version") if bundle else None)

@app.post("/score")
def score():
    data = request.get_json(silent=True) or {}
    raw = data.get("features") or data
    if set(FEATURES).issubset(set(raw.keys())):
        feats = {k: float(raw[k]) for k in FEATURES}
    else:
        feats = build_features(
            amount=raw.get("amount", 0), items_count=raw.get("items_count", 1),
            hour=raw.get("hour", 12), day_of_week=raw.get("day_of_week", 1),
            user_txn_count_1h=raw.get("user_txn_count_1h", 0),
            user_txn_count_24h=raw.get("user_txn_count_24h", 0),
            user_avg_amount=raw.get("user_avg_amount", 0),
            time_since_last_txn_min=raw.get("time_since_last_txn_min", 1440),
            failed_attempts_24h=raw.get("failed_attempts_24h", 0),
            is_international=raw.get("is_international", 0),
            is_new_device=raw.get("is_new_device", 1))
    if bundle is not None:
        import numpy as np
        x = np.array([[feats[k] for k in FEATURES]], dtype=float)
        s = float(bundle["model"].predict_proba(x)[0][1])
        source, ver = "ml:" + bundle.get("model_name", "model"), bundle.get("model_version")
    else:
        s, source, ver = heuristic_risk(feats), "heuristic-fallback", None
    s = round(max(0.0, min(0.9999, s)), 4)
    reasons = []
    if feats["amount_vs_user_avg_ratio"] >= 2: reasons.append("Amount is unusually large vs this account's history")
    if feats["user_txn_count_1h"] >= 3: reasons.append("Unusual burst of transactions in the last hour")
    if feats["failed_attempts_24h"] >= 2: reasons.append("Recent failed payment attempts")
    if feats["hour_is_night"]: reasons.append("Transaction at an unusual hour")
    if feats["is_international"]: reasons.append("International transaction")
    if feats["is_new_device"]: reasons.append("Unrecognised device")
    if feats["time_since_last_txn_min"] < 5: reasons.append("Seconds after the previous transaction")
    return jsonify(risk_score=s, risk_level=risk_level(s), source=source,
                   model_version=ver, reasons=reasons, features=feats)

if __name__ == "__main__":
    load_model()
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", "8001")))
