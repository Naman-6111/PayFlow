# Feature engineering for the risk model.
# Mirrored in server/src/utils.js (buildFeatures) — change one, change both,
# then retrain with `python train.py`.
import math

FEATURES = [
    "amount", "amount_log", "amount_per_item", "hour", "day_of_week", "hour_is_night",
    "items_count", "user_txn_count_1h", "user_txn_count_24h", "user_avg_amount",
    "amount_vs_user_avg_ratio", "time_since_last_txn_min", "failed_attempts_24h",
    "is_international", "is_new_device", "velocity_ratio",
]

def build_features(amount=0, items_count=1, hour=12, day_of_week=1, user_txn_count_1h=0,
                   user_txn_count_24h=0, user_avg_amount=0, time_since_last_txn_min=1440,
                   failed_attempts_24h=0, is_international=0, is_new_device=1):
    amount = float(amount or 0)
    items_count = max(1, int(items_count or 1))
    avg = float(user_avg_amount or 0)
    return {
        "amount": amount,
        "amount_log": math.log1p(amount),
        "amount_per_item": round(amount / items_count, 2),
        "hour": int(hour),
        "day_of_week": int(day_of_week),
        "hour_is_night": 1 if int(hour) in (0, 1, 2, 3, 4, 5) else 0,
        "items_count": items_count,
        "user_txn_count_1h": int(user_txn_count_1h or 0),
        "user_txn_count_24h": int(user_txn_count_24h or 0),
        "user_avg_amount": avg,
        "amount_vs_user_avg_ratio": round(amount / avg, 3) if avg > 0 else 1.0,
        "time_since_last_txn_min": min(int(time_since_last_txn_min or 1440), 10080),
        "failed_attempts_24h": int(failed_attempts_24h or 0),
        "is_international": int(is_international or 0),
        "is_new_device": int(is_new_device or 0),
        "velocity_ratio": float(user_txn_count_1h or 0) / max(1, int(user_txn_count_24h or 0) + 1),
    }

def heuristic_risk(f):
    s = 0.0
    s += min(0.25, max(0.0, f["amount_vs_user_avg_ratio"] - 1) * 0.08)
    s += min(0.20, f["user_txn_count_1h"] * 0.05)
    s += min(0.15, f["failed_attempts_24h"] * 0.05)
    if f["hour_is_night"]: s += 0.08
    if f["is_international"]: s += 0.10
    if f["is_new_device"]: s += 0.07
    if f["time_since_last_txn_min"] < 5: s += 0.10
    if f["amount"] > 500: s += 0.08
    return max(0.0, min(0.99, s))

def risk_level(score):
    return "high" if score >= 0.80 else ("medium" if score >= 0.30 else "low")
