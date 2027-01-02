=== greet ===
{ flag("ending_help") or flag("ending_confront"):
    -> epilogue
}
{ flag("met_tam"):
    "Ho there."
    { quest("q_lamb") == 0:
        He shades his eyes towards the woods. "You've not seen a [[lamb]] about? She got out at dusk."
    }
- else:
    A sunburnt farmer leans on his rake. "Name's Tam. If you're here to help, grab a rake. If you're here to rob me, there's nothing left — the [[wolves]] got it."
    ~ setFlag("met_tam", true)
}
-> END

=== topic_name ===
"Tam. Just Tam."
-> END

=== topic_job ===
"Farmer. Wheat, a few sheep. Fewer sheep every week, thanks to the [[wolves]]. And the storm knocked down half my [[wheat]]."
-> END

=== topic_wheat ===
"The storm flattened it. Take what's lying loose — Edda can grind it, better than letting it rot."
-> END

=== topic_wolves ===
{
- quest("q_wolves") == 0:
    "A pack has denned up in the woods below the barrow hill. Kill three of the brutes and I'll pay you what I can."
    ~ setQuest("q_wolves", 10)
    ~ learn("den")
- quest("q_wolves") == 100:
    "Haven't lost a sheep since. Bless you."
- quest("q_wolves") == 20:
    "Three of them? Ha! Here — it's not much, but it's honest coin."
    ~ setQuest("q_wolves", 100)
- else:
    "Three wolves. The den's in the woods below the barrow hill."
}
-> END

=== topic_den ===
"Rocks and bones, down in the woods below the barrow hill. Brannoc ran from there yesterday screaming about his hammer."
-> END

=== topic_come ===
{
- quest("q_wolves") != 100 or not flag("w_tam"):
    "Come where? There's wolves, and there's wheat, and there's me."
- else:
    He looks past you at the rim, where the sky drops away. "You're going after the one I saw on the barrow hill. I've a rake and a strong back, and nobody's ever asked me off this rock before." He sets the rake against the fence.
    { recruit("warrior"):
        "Lead on."
    - else:
        "Looks like you've no room for a farmer. Ask me again if that changes."
    }
}
-> END

=== topic_bye ===
"Mind the furrows."
-> END

=== topic_unknown ===
"Couldn't tell you."
-> END

=== topic_stranger ===
{ flag("crystal_oljaer_seen") or flag("w_tam"):
    "Now you ask it — aye. A week back I was up before dawn with a ewe lambing, and I saw someone come down off the barrow hill. Small, hooded, quick on their feet. There was a light in their hands, violet, like a coal that's the wrong colour. Then the lights over the barrow started, every night since."
    ~ setFlag("w_tam", true)
    { quest("q_wolves") == 100:
        "If you're going after them, I'd [[come]]. Somebody ought to."
    }
- else:
    "Strangers? Only you lot."
}
-> END

=== epilogue ===
~ setFlag("epi_tam", true)
{ flag("ending_help"):
    Tam leans on his rake and squints at the sky. "Stars stopped wobbling. My old mother says the nights look the way they did when she was a girl. Whatever you did out there — the wolves are thinner this year, too. Good."
- else:
    Tam leans on his rake. "Heard the old wizard died. Heard his girl ran off into the drift with nothing." He spits. "The sky's steady, I'll give you that. Doesn't feel like a thing to cheer, somehow."
}
-> END

=== topic_lamb ===
{ quest("q_lamb") == 100:
    "She's in the field, fat as butter. Thank you."
    -> END
}
{ quest("q_lamb") >= 10 and near("lamb", 14):
    The lamb butts Tam's knee and he scoops her up, laughing. "There you are, you daft thing! And not a tooth mark on you." He sets her down in the field. "I owe you."
    ~ follow("lamb", false)
    ~ setQuest("q_lamb", 100)
    -> END
}
{ quest("q_lamb") >= 10:
    "Out by the edge of the wolf woods, last I heard her. Bring her home before the wolves do."
    -> END
}
"My best ewe's lamb got out at dusk and she's out by the wolf woods, bleating her head off. I can't leave the field. If you find her, she'll follow you home."
~ setQuest("q_lamb", 10)
-> END
