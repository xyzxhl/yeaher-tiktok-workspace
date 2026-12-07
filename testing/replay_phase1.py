"""Replay normalized, synthetic TikTok events and verify the PRD reference totals."""

from datetime import datetime
import json
from pathlib import Path


FIXTURE = Path(__file__).parent / "fixtures" / "tiktok_phase1.json"
METRICS = ("view_count", "like_count", "comment_count", "share_count")


def timestamp(value):
    result = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("An observation needs a timezone")
    return result


def published_posts(attempts, events):
    by_receipt = {attempt["receipt"]: attempt for attempt in attempts}
    posts = {}
    by_task = {}
    for event in events:
        attempt = by_receipt.get(event["receipt"])
        if not attempt or attempt["account"] != event["account"]:
            raise ValueError("Unknown or mismatched receipt")
        if event["op"] == "accepted":
            continue
        if event["op"] != "completed" or not event.get("video_id"):
            raise ValueError("Incomplete final receipt")
        task = attempt["task"]
        post = event["video_id"]
        if posts.get(post, task) != task or by_task.get(task, post) != post:
            raise ValueError("Conflicting post attribution")
        posts[post] = task
        by_task[task] = post
    return posts


def latest_snapshots(posts, snapshots, cutoff):
    latest = {}
    for row in snapshots:
        post = row["video_id"]
        observed = timestamp(row["observed_at"])
        if post not in posts or observed > cutoff:
            continue
        if post not in latest or timestamp(latest[post]["observed_at"]) < observed:
            latest[post] = row
    return latest


def aggregate(rows):
    complete = [row for row in rows if all(row.get(key) is not None for key in METRICS)]
    denom = sum(row["view_count"] for row in complete)
    interactions = sum(sum(row[key] for key in METRICS[1:]) for row in complete)
    totals = {}
    for key in METRICS:
        values = [row[key] for row in rows if row.get(key) is not None]
        totals[key] = sum(values) if values else None
    return totals, round(interactions * 100 / denom, 2) if denom else None, len(complete)


def check(actual, expected):
    if actual != expected:
        raise AssertionError(f"{actual!r} != {expected!r}")


def main():
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    check(data["environment"], "synthetic")
    case_ids = [case["id"] for case in data["cases"] if case.get("payload") and case["expected"]]
    expected_ids = {f"{group}{i:02d}" for group in "HASRDO" for i in range(1, 5)}
    expected_ids.update(f"I{i:02d}" for i in range(1, 10))
    check(set(case_ids), expected_ids)
    check(len(case_ids), len(expected_ids))
    cutoff = timestamp(data["as_of"])
    posts = published_posts(data["attempts"], data["synthetic_stream"] * 2)
    tasks = data["tasks"]
    check(posts, {task["video_id"]: task["id"] for task in tasks if task.get("video_id")})
    latest = latest_snapshots(posts, data["snapshots"] * 2, cutoff)
    totals, rate, coverage = aggregate(list(latest.values()))
    check(coverage, len(posts))
    complete = set(posts.values())
    planned = [task for task in tasks if task["status"] != "cancelled"]
    overdue = [task for task in planned if task["id"] not in complete and timestamp(task["planned"]) < cutoff]
    computed = dict(planned=len(planned), published=len(complete), overdue=len(overdue),
                    completion_pct=round(100 * len(complete) / len(planned), 1),
                    views=totals["view_count"], likes=totals["like_count"],
                    comments=totals["comment_count"], shares=totals["share_count"], engagement_pct=rate)
    check(computed, data["expected"])
    first = data["snapshots"][0]
    historical = latest_snapshots(posts, data["snapshots"], timestamp(first["observed_at"]))
    check(historical[first["video_id"]]["view_count"], 80)
    zero = dict.fromkeys(METRICS, 0)
    partial = dict(zero, view_count=40, share_count=None)
    check(aggregate([zero, partial]), (dict(zero, view_count=40), None, 1))
    corrupt = dict(data["synthetic_stream"][-1], account="B")
    try:
        published_posts(data["attempts"], [corrupt])
    except ValueError:
        pass
    else:
        raise AssertionError("Cross-account receipt accepted")
    print(json.dumps({"mode": "synthetic reference replay", "catalogued_cases": len(case_ids),
                      "computed": computed}, indent=2))


if __name__ == "__main__":
    main()
