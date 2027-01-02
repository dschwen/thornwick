// Brenna, ranger (ROADMAP 5): the first companion, met on the path to the wolf woods.
// She joins for the asking, so a new leader never faces the cellar or the wolves alone.
=== greet ===
{ pflag("left_brenna"):
    Brenna doesn't look up from her bowstring. "You made your choice. I made mine."
    -> END
}
{ flag("met_brenna"):
    "Still here. Still counting wolves. Want me to [[join]] you?"
- else:
    A woman in a green hunting coat crouches over a paw print in the mud, bow across her knees. "Careful. The [[wolves]] have been coming this far down at night. I'm Brenna. I track them for whoever pays, and lately nobody pays."
    ~ setFlag("met_brenna", true)
}
-> END

=== topic_name ===
"Brenna. My father named me after a river on a shard that isn't there any more."
-> END

=== topic_job ===
"Tracker. Hunter. I can open a lock if nobody's watching. On a rock this small, that's three jobs and no wages."
-> END

=== topic_wolves ===
"A pack, denned up in the woods below the barrow hill. They're thin and hungry, which makes them bold. I'd not go at them alone, and I'd rather not watch you try. I could [[join]] you."
-> END

=== topic_join ===
{ pflag("left_brenna"):
    "No. Not after that."
    -> END
}
{ inParty("brenna"):
    "I'm already here."
    -> END
}
"No fee. Feed me and point me at something worth the arrows."
{ recruit("ranger"):
    She slings the bow and falls in beside you. "Lead on. I'll watch the trees."
- else:
    "You've a full company. Come back if a space opens."
}
-> END

=== topic_stranger ===
"A girl in a hood, off the barrow hill before dawn. Light feet, like she'd done it before. She didn't leave tracks a hound could follow; she left tracks a hound wouldn't."
-> END

=== topic_bye ===
"Keep the wind in your face."
-> END

=== topic_unknown ===
"Ask me about tracks. Anything else, ask Rook."
-> END
