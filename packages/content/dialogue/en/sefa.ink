=== greet ===
{ flag("cure_brewed"):
    "He's sitting up. He ate. He laughed." She wipes her eyes on her sleeve. "I'll put it all back, I swear it. Every last drop of light."
    -> END
}
{ flag("sefa_choice") == "finish":
    She doesn't look up from the bed. "You said you'd let me be. Then let me be."
    -> END
}
{ flag("met_sefa"):
    "You again. He's sleeping. Keep your voice down."
    { not flag("sefa_choice"):
        She watches you, the satchel held tight. "Well? Are you going to [[help]] me, or [[force]] it out of my hands? Or will you [[leave]] us alone?"
    }
- else:
    { flag("sefa_escaped_vault"):
        She knows you at once. "You. From the vault on Vesk Tor." Her hand goes to a raw red mark on her wrist where your blow caught her. "I should have known you'd follow me home."
    }
    A slight young woman in a grey cloak is on her feet the moment you step in, a satchel clutched to her chest, violet light leaking between her fingers. Behind her an old man sleeps in a narrow bed. "You. From Oljaer. From Aumen. You've been one step behind me the whole way." Her voice cracks. "Whatever you've come to do, do it quietly. My [[father]] is sleeping."
    ~ setFlag("met_sefa", true)
    { quest("q_shadow") < 80:
        ~ setQuest("q_shadow", 80)
    }
    "So what is it? Will you [[help]] me? Will you [[force]] the light out of my hands? Or will you [[leave]] us alone?"
}
-> END

=== topic_help ===
{ flag("sefa_choice") == "confront" or flag("sefa_choice") == "finish":
    "It's too late for that."
    -> END
}
{ flag("sefa_choice") == "help":
    "Ithren's [[cure]]. Bring me the three things and I'll try it."
    -> END
}
"Help me?" She searches your face for the trick, and finds none. "Then help me keep him alive without the light. Ithren swears there's a [[cure]]. If it's real, I'll stop."
~ setFlag("sefa_choice", "help")
{ quest("q_cure") == 0:
    ~ setQuest("q_cure", 10)
}
-> END

=== topic_force ===
{ flag("sefa_choice"):
    "You've made your choice already."
    -> END
}
"You'd take it from me? With him lying right there?" Her face goes white, then hard. "No. Not while there's a drop of light left in the Lantern." The satchel flares. The air turns to frost, and she is gone through the door, running for the tower.
~ setFlag("sefa_choice", "confront")
~ script("sefa_confront")
-> END

=== topic_leave ===
{ flag("sefa_choice"):
    "You've made your choice already."
    -> END
}
She stares at you. Then, quietly: "Thank you." She turns back to the bed, and the satchel's light runs down into the old man's hands like water. Far above, something in the sky shifts.
~ setFlag("sefa_choice", "finish")
~ setFlag("sefa_let_be", true)
-> END

=== topic_name ===
"Sefa Vey. You know that already. Odric's ledger, I suppose. I should have signed another name."
-> END

=== topic_job ===
"Keeping my father alive. That's all I do now."
-> END

=== topic_father ===
"Corvin Vey. He saved the world once, and the world gave him a hundred years of dying for it. The [[wasting]] is nearly done with him. The crystals' light holds it back."
-> END

=== topic_wasting ===
"Ithren says the light feeds it, and babbles about some old [[cure]]. Ithren's an old man who likes his books. When I bring the light, my father breathes easier. That's all I know."
-> END

=== topic_crystal ===
"I know what I'm doing to them. I know about the rubble out past Oljaer. I'm not a fool." Her hands shake. "But every shard in the sky can spare a little light, and I can't spare him. It's all in my [[satchel]]."
-> END

=== topic_stranger ===
-> topic_crystal

=== topic_satchel ===
"Everything I've taken is in here. I haven't used it all. I couldn't." She holds it tighter.
-> END

=== topic_cure ===
{ quest("q_cure") == 0:
    "There's no cure. There's only more light."
    -> END
}
{ has("starglass_dew", 1) and has("heartsease", 1) and has("warden_ash", 1):
    You set the dew, the root and the ash on the table. Sefa stares at them for a long moment. Then she rolls up her sleeves. "Ithren's old cure. Father's own recipe. If this doesn't work—" She doesn't finish. She works through the night, and the house fills with a smell like rain on stone. At dawn she lifts her father's head and he drinks.
    ~ take("starglass_dew", 1)
    ~ take("heartsease", 1)
    ~ take("warden_ash", 1)
    ~ script("heal_corvin")
    -> END
}
"Ithren's cure. Dew from the lens at the dead of night, heartsease, the ash of an oath-keeper." She laughs, a little wildly. "If you bring me all three, I'll try it. I'll stop. I swear I'll stop, if it works."
-> END

=== topic_bye ===
"Close the door behind you."
-> END
