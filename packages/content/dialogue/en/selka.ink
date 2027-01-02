// Selka, mage (ROADMAP 5): Ithren's former apprentice. She grew up with Sefa Vey, so
// she joins once the party knows who the thief is, and may leave over how it ends.
=== greet ===
{ pflag("left_selka"):
    Selka won't meet your eyes. "I can't stand beside you after that. Don't ask me to."
    -> END
}
{ flag("met_selka"):
    "Back again. Is it about [[sefa]], or the lamps?"
- else:
    A young woman in ink-stained robes is trimming a lamp wick with more care than it needs. "Selka. I was Ithren's apprentice, before I was old enough to be rude to him. If you're here about the [[crystal]], you're late; everyone is."
    ~ setFlag("met_selka", true)
}
-> END

=== topic_name ===
"Selka. Just Selka; my family never had a name worth carrying."
-> END

=== topic_job ===
"I keep the lamps lit and the wards straight. Small magic. Honest magic. It doesn't drain anything."
-> END

=== topic_crystal ===
"It's at the foot of the Lantern, and it's been crying since the night she left. Crystals don't cry. This one does."
-> END

=== topic_sefa ===
{ flag("w_ithren"):
    She sets the wick down. "So he told you. We lit these lamps together when we were nine. She was better at it than me." Her voice drops. "If you're going after her, I'm coming. Someone there has to want her back alive. Let me [[join]] you."
- else:
    "Who? Ask Ithren about the Veys. It isn't mine to tell."
}
-> END

=== topic_join ===
{ pflag("left_selka"):
    "No. Don't ask me again."
    -> END
}
{ inParty("selka"):
    "I'm here."
    -> END
}
{ not flag("w_ithren"):
    "Not before you know what you're chasing. Talk to Ithren."
    -> END
}
{ recruit("mage"):
    She pockets the wick-trimmer as if it were a wand. "Then let's find her before the sky does."
- else:
    "You've enough hands. I'll be at the lamps."
}
-> END

=== topic_bye ===
"Mind the wards on the stairs."
-> END

=== topic_unknown ===
"Ask Ithren. He knows everything, and likes to be asked."
-> END
