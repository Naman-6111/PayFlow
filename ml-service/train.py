"""
Train the PayFlow fraud-risk model.

Generates a realistic synthetic transaction dataset with known fraud patterns
(velocity bursts, amount-vs-history anomalies, night-time international spend on
new devices after failed attempts), then compares Logistic Regression vs
Random Forest and persists the best model to model.pkl + metrics.json.

Usage:  python train.py [n_rows] [path/to/your.csv]
If a CSV path is given it must contain the FEATURES columns + a `label` column.
"""
import json, os, pickle, sys
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from features import FEATURES, build_features  # noqa: E402

rng = np.random.default_rng(42)

def synthetic(n=30000):
    rows, labels = [], []
    for _ in range(n):
        legit = rng.random() < 0.93
        # legit profiles: 80% ordinary, 20% "risky-looking" legit (travelling, new phone, big purchase)
        # fraud profiles: 75% obvious, 25% stealth (small, daytime, known device) — keeps classes overlapping
        risky_legit = legit and rng.random() < 0.35
        stealth_fraud = (not legit) and rng.random() < 0.45
        if legit and not risky_legit:
            amount = float(np.clip(rng.lognormal(3.4, 0.7), 3, 400))
            avg = amount * float(rng.uniform(0.4, 2.0))
            f = build_features(amount=amount, items_count=int(rng.integers(1, 6)),
                hour=int(rng.integers(6, 24)), day_of_week=int(rng.integers(0, 7)),
                user_txn_count_1h=int(rng.poisson(0.6)), user_txn_count_24h=int(rng.poisson(2.5)),
                user_avg_amount=avg, time_since_last_txn_min=int(rng.uniform(30, 4000)),
                failed_attempts_24h=int(rng.poisson(0.2)), is_international=int(rng.random() < 0.08),
                is_new_device=int(rng.random() < 0.15))
        elif risky_legit:
            amount = float(np.clip(rng.lognormal(4.3, 0.6), 40, 900))
            avg = amount * float(rng.uniform(0.3, 0.9))
            f = build_features(amount=amount, items_count=int(rng.integers(1, 6)),
                hour=int(rng.choice([0,1,2,3,21,22,23,10,14,18])), day_of_week=int(rng.integers(0, 7)),
                user_txn_count_1h=int(rng.poisson(1.6)), user_txn_count_24h=int(rng.poisson(4.5)),
                user_avg_amount=avg, time_since_last_txn_min=int(rng.uniform(5, 300)),
                failed_attempts_24h=int(rng.poisson(0.8)), is_international=int(rng.random() < 0.55),
                is_new_device=int(rng.random() < 0.65))
        elif stealth_fraud:
            amount = float(np.clip(rng.lognormal(4.0, 0.5), 30, 500))
            avg = amount * float(rng.uniform(0.15, 0.6))
            f = build_features(amount=amount, items_count=int(rng.integers(1, 4)),
                hour=int(rng.integers(8, 22)), day_of_week=int(rng.integers(0, 7)),
                user_txn_count_1h=int(rng.poisson(1.2)), user_txn_count_24h=int(rng.poisson(3.5)),
                user_avg_amount=avg, time_since_last_txn_min=int(rng.uniform(10, 600)),
                failed_attempts_24h=int(rng.poisson(0.7)), is_international=int(rng.random() < 0.25),
                is_new_device=int(rng.random() < 0.35))
        else:
            amount = float(np.clip(rng.lognormal(5.2, 0.6), 120, 2500))
            avg = amount * float(rng.uniform(0.05, 0.35))
            f = build_features(amount=amount, items_count=int(rng.integers(1, 4)),
                hour=int(rng.choice([0,1,2,3,4,5,22,23])), day_of_week=int(rng.integers(0, 7)),
                user_txn_count_1h=int(rng.integers(3, 10)), user_txn_count_24h=int(rng.integers(5, 20)),
                user_avg_amount=avg, time_since_last_txn_min=int(rng.uniform(0, 20)),
                failed_attempts_24h=int(rng.integers(1, 6)), is_international=int(rng.random() < 0.6),
                is_new_device=int(rng.random() < 0.8))
        rows.append([f[k] for k in FEATURES]); labels.append(0 if legit else 1)
    labels_arr = np.array(labels)
    flip = rng.random(len(labels_arr)) < 0.025
    labels_arr[flip] = 1 - labels_arr[flip]
    return np.array(rows, dtype=float), labels_arr

def main():
    csv_path = sys.argv[2] if len(sys.argv) > 2 else None
    if csv_path:
        import pandas as pd
        df = pd.read_csv(csv_path)
        X, y = df[FEATURES].to_numpy(dtype=float), df["label"].to_numpy(dtype=int)
        print(f"Loaded {len(df)} rows from {csv_path}")
    else:
        n = int(sys.argv[1]) if len(sys.argv) > 1 else 30000
        X, y = synthetic(n)
        print(f"Generated {n} synthetic rows (fraud rate {y.mean():.1%})")

    from sklearn.model_selection import train_test_split, StratifiedKFold, cross_val_score
    from sklearn.ensemble import RandomForestClassifier
    from sklearn.linear_model import LogisticRegression
    from sklearn.pipeline import Pipeline
    from sklearn.preprocessing import StandardScaler
    from sklearn.metrics import roc_auc_score, classification_report

    Xtr, Xte, ytr, yte = train_test_split(X, y, test_size=0.2, random_state=42, stratify=y)
    candidates = {
        "logistic_regression": Pipeline([("scaler", StandardScaler()),
            ("clf", LogisticRegression(max_iter=1000, class_weight="balanced"))]),
        "random_forest": RandomForestClassifier(n_estimators=300, max_depth=12,
            class_weight="balanced_subsample", n_jobs=-1, random_state=42),
    }
    results, best_name, best_model, best_auc = {}, None, None, -1
    for name, model in candidates.items():
        model.fit(Xtr, ytr)
        auc = float(roc_auc_score(yte, model.predict_proba(Xte)[:, 1]))
        cv = float(cross_val_score(model, Xtr, ytr, cv=StratifiedKFold(3, shuffle=True, random_state=42), scoring="roc_auc").mean())
        results[name] = {"test_roc_auc": round(auc, 4), "cv_roc_auc": round(cv, 4)}
        print(f"{name}: test ROC-AUC={auc:.4f}  CV={cv:.4f}")
        if auc > best_auc: best_name, best_model, best_auc = name, model, auc

    print(classification_report(yte, best_model.predict(Xte), target_names=["legit", "fraud"]))
    bundle = {"model": best_model, "features": FEATURES, "model_name": best_name,
              "model_version": "payflow-risk-v1", "metrics": results}
    with open(os.path.join(HERE, "model.pkl"), "wb") as fh:
        pickle.dump(bundle, fh)
    with open(os.path.join(HERE, "metrics.json"), "w") as fh:
        json.dump({"best_model": best_name, "features": FEATURES, "results": results,
                   "train_rows": int(len(Xtr)), "test_rows": int(len(Xte))}, fh, indent=2)
    print(f"Saved best model ({best_name}, ROC-AUC {best_auc:.4f}) -> model.pkl")

if __name__ == "__main__":
    main()
