=== greet ===
{ flag("met_hesk"):
    "Gannet's fed and ready, if you've the fare."
- else:
    A broad man with a salt-grey beard is coiling rope by a lean green skyship. "Hesk. I run the Lantern packet — the [[gannet]], out along the long orbit to [[far_lantern]] and back. Not many ask."
    ~ setFlag("met_hesk", true)
}
-> END

=== topic_name ===
"Hesk. Just Hesk."
-> END

=== topic_job ===
"I fly the long run. Fourteen hours out to [[far_lantern]], fourteen back. Three hundred crowns for your lot. Say [[passage]] when you mean it."
-> END

=== topic_gannet ===
"She's the fastest wings in the drift, and she needs to be: Far Lantern runs on a wider orbit than ours, so some weeks it's a short hop and some weeks it's half the sky."
-> END

=== topic_far_lantern ===
"Little shard with a big tower — the Lantern. Wizards built it, back when there were wizards. Quiet folk. I took a girl out there four nights ago. Didn't say a word the whole way, just held her bag like it was a baby."
-> END

=== topic_stranger ===
-> topic_far_lantern

=== topic_passage ===
"Three hundred crowns, fourteen hours. Say [[sail]] when you're ready."
-> END

=== topic_sail ===
{ gold() < 300:
    "Three hundred crowns. The Gannet eats like a dragon, because she is one."
    -> END
}
"Hold on to something."
~ sail("aumen_far_lantern")
-> END

=== topic_bye ===
"Fair winds."
-> END
