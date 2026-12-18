if (.runs | type) != "array" then error("Invalid SARIF report") else . end
| [.runs[]
    | . as $run
    | ($run.tool.driver.rules // []
       | map({key: .id, value: (.properties["security-severity"] // 0 | tonumber)})
       | from_entries) as $scores
    | $run.results[]?
    | ($scores[.ruleId] // 0) as $score
    | select($score >= 7)
    | {id: .ruleId, package: .message.text, severity: (if $score >= 9 then "Critical" else "High" end)}]
| unique
| sort_by(.severity, .id, .package)
| . as $findings
| "\(map(select(.severity == "Critical")) | length) Critical, \(map(select(.severity == "High")) | length) High",
  (.[0:15][] | "• \(.severity) | \(.id) | \(.package[0:120])"),
  (if length > 15 then "\($findings | length - 15) more; download the OSV report from the workflow run." else empty end)
