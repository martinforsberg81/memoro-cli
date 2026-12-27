section: Fixed

- **An agy model's quota refusal is lifted when agy's usage read shows room.**
  On 2026-12-22 the only configured agy model was refused for 149 hours, until
  2026-12-28. Its quota came back earlier, `/usage` read 0 % used, and the
  runner still passed agy by, because a clean read lifted only provider-wide
  refusals. It now lifts a model's quota refusal too, and `runner.log` says so.
  A model set aside for cutting sessions short stays set aside:
  `model-capacity.json` marks those in an optional `model_set_aside` list.
