=== greet ===
{ flag("met_tesk"):
    "Back for the dark, are you?"
- else:
    An old miner with a lamp on his cap sits on a crate at the mouth of the mine, whittling. "You'll be wanting the [[deep_cut]], then. Everybody wants something from it. Tesk. Forty years underground."
    ~ setFlag("met_tesk", true)
}
-> END

=== topic_name ===
"Tesk. Just Tesk. The mine took the rest."
-> END

=== topic_job ===
"I go down, I look, I come up. I'm the last one who does. The rest of the crew [[broke]] away."
-> END

=== topic_deep_cut ===
"Three levels. The top's safe enough. The middle is where the [[crawlers]] nest, and the crew that broke away hold the bottom workings. Past them, in the old north gallery, there's a cold thing that doesn't breathe."
-> END

=== topic_broke ===
"Guild miners, fed up with Vane's dues. They took the low workings and keep the ore for themselves. They'd sooner stick a pick in you than talk."
-> END

=== topic_crawlers ===
"Ice crawlers. Pale things, all legs. Their bite goes bad in you. Bring something for poison."
-> END

=== topic_bye ===
"Keep your lamp lit."
-> END
