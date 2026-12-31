=== greet ===
{ flag("met_brisk"):
    "Still need a blade? It's a [[hire]] or a goodbye."
- else:
    A lean woman in a patched brigandine sits on a crate by the dock, sharpening a short sword. "Brisk. I fight for coin and I don't ask where we're going. If you're short a pair of hands, say [[hire]]."
    ~ setFlag("met_brisk", true)
}
-> END

=== topic_name ===
"Brisk. It's what the pilots call me. I get things done quickly."
-> END

=== topic_job ===
"Sellsword. Ferry guard, mostly. The skyships pay me to stand at the rail and look fierce. It's dull work since the wyrms stopped coming this far in."
-> END

=== topic_stranger ===
"A hooded girl, few nights back, waiting for the Gannet. Kept her hand on her bag the whole time. I know that look: somebody carrying something they can't afford to lose."
-> END

=== topic_hire ===
{ gold() < 150:
    "A hundred and fifty crowns, and I'm yours till the money runs out. It won't run out; I'm cheap to keep."
    -> END
}
"A hundred and fifty crowns. Up front."
{ recruit("ranger"):
    ~ pay(150)
    She sheathes the sword and stands. "Done. Point me at something."
- else:
    "You've a crowd already. I don't share a campfire with more than five."
}
-> END

=== topic_bye ===
"Mind the rail."
-> END

=== topic_unknown ===
"Ask a pilot."
-> END
