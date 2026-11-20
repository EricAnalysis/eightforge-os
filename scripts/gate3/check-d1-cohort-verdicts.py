"""Gate 3 D1 cohort assertion: compare a real-document qualification run log
(scripts/verify-gate3-legacy-backfill-disposable.py output over the 17 frozen
cohort scripts in docs/audits/gate3-existing-project-cohort-2026-11-18/
qualification) with the frozen expectation, field by field.

Usage:
  python scripts/gate3/check-d1-cohort-verdicts.py <run.log>            assert
  python scripts/gate3/check-d1-cohort-verdicts.py --freeze <run.log>   (re)write the expectation
  python scripts/gate3/check-d1-cohort-verdicts.py --expected <file.json> <run.log>
      assert against another frozen expectation of the same shape (e.g. the
      V1 integration expectation, which lists each deliberate change)

The expectation records, per document copy, every served/withheld field and
the rate summary and the document coverage, plus the D1 set: the 29 fields (28 formerly scoped-verified,
1 duplicate-source) that must stay withheld. Any difference fails: a D1 field
served again, an unrelated promotion or withholding, or a changed invoice or
rate value. Exit 0 only on an exact match.
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXPECTED = ROOT / "docs/audits/gate3-d1-contract-fact-semantics-2026-11-18/expected-cohort-verdicts.json"
DOCUMENTS = [
    "golden-contract", "golden-inv-2026-002", "golden-inv-2026-003", "goodlettsville-price-sheet",
    "goodlettsville-contract", "goodlettsville-inv-H01", "goodlettsville-inv-H02", "goodlettsville-inv-H03",
    "goodlettsville-inv-H04", "goodlettsville-inv-T01", "post-disaster", "mvsu-exhibit-a", "williamson-contract",
    "tdot-contract", "lee-contract", "tdot-inv-CLA-H01", "tdot-inv-DAV-H01",
]


def parse(path: Path) -> dict:
    out: dict = {}
    doc = None
    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^(?:PASS|FAIL) .*?([A-Za-z0-9-]+)\.sql", line) or re.match(r"^.*qualification.([A-Za-z0-9-]+)\.sql PASS", line)
        if m:
            doc = m.group(1)
            if line.startswith("FAIL"):
                raise SystemExit(f"run log has a failed script: {doc}")
            continue
        c = re.search(r"QUALIFY PC document=(\S+) coverage=(\S+) inventory=(\S+) duplicate_of=(\S+)", line)
        if c and doc is not None:
            out.setdefault(f"{doc}#{c.group(1)[-3:]}", {})["__coverage"] = (
                f"{c.group(2)}/{c.group(3)}/dup={'none' if c.group(4) == '<NULL>' else c.group(4)[-3:]}")
            continue
        m = re.search(r"QUALIFY PC document=(\S+) (served|withheld|rates)=(.*)$", line)
        if not m or doc is None:
            continue
        rec = out.setdefault(f"{doc}#{m.group(1)[-3:]}", {})
        val = json.loads(m.group(3))
        if m.group(2) == "served":
            for k, v in val.items():
                rec[k] = f"{v[0]}:{v[1]}"
        elif m.group(2) == "withheld":
            for k, v in val.items():
                rec[k] = f"withheld:{v}"
        else:
            rec["__rates"] = json.dumps(val, sort_keys=True)
    return out


def main() -> int:
    args = sys.argv[1:]
    expected_path = EXPECTED
    if args[:1] == ["--expected"]:
        expected_path, args = Path(args[1]), args[2:]
    freeze = args[:1] == ["--freeze"]
    run = parse(Path(args[-1]))
    missing = [d for d in DOCUMENTS if not any(k.startswith(d + "#") for k in run)]
    if missing:
        print("MISSING FIXTURES:", ", ".join(missing))
        return 1
    if freeze:
        prior = json.loads(EXPECTED.read_text(encoding="utf-8")) if EXPECTED.exists() else {}
        EXPECTED.write_text(json.dumps({"d1_withheld": prior.get("d1_withheld", []), "verdicts": run},
                                       indent=1, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
        print(f"FROZE {sum(len(v) for v in run.values())} fields across {len(run)} document copies")
        return 0
    expected = json.loads(expected_path.read_text(encoding="utf-8"))
    failures = []
    for item in expected["d1_withheld"]:
        got = run.get(item["document"], {}).get(item["field"])
        if not (got or "").startswith("withheld:"):
            failures.append(f"D1 {item['document']} {item['field']}: expected withheld, got {got}")
    keys = set(expected["verdicts"]) | set(run)
    for key in sorted(keys):
        want, got = expected["verdicts"].get(key, {}), run.get(key, {})
        for field in sorted(set(want) | set(got)):
            if want.get(field) != got.get(field):
                failures.append(f"{key} {field}: expected {want.get(field)} got {got.get(field)}")
    d1 = len(expected["d1_withheld"])
    fields = sum(len(v) for v in run.values())
    if failures:
        print("COHORT VERDICTS: FAIL")
        print("\n".join(failures))
        return 1
    print(f"COHORT VERDICTS: PASS ({len(DOCUMENTS)} documents, {len(run)} copies, {fields} fields exact; "
          f"{d1} D1 fields withheld)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
