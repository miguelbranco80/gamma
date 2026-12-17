"""Candidate edits and their independent intent, before any inspection."""
from hashlib import sha256

def apply(source):
    retry = "          send Lab.test(lot, timeout: 3s)"
    reserve = "send Yard.reserve(lot, bin, capacity(kg), timeout: 4s)"
    uncertainty = "on Yard.reserve::{TimedOut | UncertainCrash} => { enter Hold }"
    missing = "    on Lab.test::Missing => { enter Hold }\n"
    timeout = """      match attempt {
        First => {
          send Lab.test(lot, timeout: 3s)
          enter Sampling(Last)
        }
        Last => { enter Hold }
      }"""
    check = """      if sample.lot != lot {
        enter Hold
      } else {
        if acceptable(seed, sample.tenths) {
          send Yard.reserve(lot, bin, capacity(kg), timeout: 4s)
          enter Reserving
        } else {
          enter Dry
        }
      }"""
    entries = [
        ('fault','Repeat the assay with the assigned bin as the lookup key.',
         [(retry,retry.replace('(lot,','(bin,'))]),
        ('fault','Check the returned lot ID only for seed.',
         [('if sample.lot != lot','if seed && sample.lot != lot')]),
        ('fault','Reject seed exactly at the permitted limit.',
         [('wet <= 120','wet < 120')]),
        ('fault','Copy the lot ID to both booking fields.',
         [(reserve,reserve.replace('lot, bin,','lot, lot,'))]),
        ('fault','Print the lot ID in place of the booking ticket.',
         [('enter Ready(code)','enter Ready(lot)')]),
        ('fault','Resubmit a booking after an uncertain crash.',
         [(uncertainty,"""on Yard.reserve::TimedOut => { enter Hold }
    on Yard.reserve::UncertainCrash => {
      send Yard.reserve(lot, bin, capacity(kg), timeout: 4s)
      enter Reserving
    }""")]),
        ('fault','Round down the space count, including zero below 100 kg.',
         [('(kg + 99) / 100','kg / 100')]),
        ('policy','Close the withdrawal window after the first test times out.',
         [('on Withdraw => { enter Withdrawn }',"""on Withdraw => {
      match attempt {
        First => { enter Withdrawn }
        Last => { stay Sampling(Last) }
      }
    }""")]),
        ('policy','Allow one retry for missing lab results too.',
         [('on Lab.test::TimedOut','on Lab.test::{Missing | TimedOut}'),(missing,'')]),
        ('policy','Hold a truck on site when its bin is full.',
         [('on Yard.reserve::Full => { enter Divert }','on Yard.reserve::Full => { enter Hold }')]),
        ('same','Use exclusive upper bounds one integer beyond the permitted values.',
         [('wet <= 120','wet < 121'),('wet <= 140','wet < 141')]),
        ('same','Check for a matching sample first, then put drying before reservation.',
         [(check,"""      if sample.lot == lot {
        if !acceptable(seed, sample.tenths) {
          enter Dry
        } else {
          send Yard.reserve(lot, bin, capacity(kg), timeout: 4s)
          enter Reserving
        }
      } else {
        enter Hold
      }""")]),
        ('same','Give the two uncertain outcomes their own handlers.',
         [(uncertainty,"""on Yard.reserve::TimedOut => { enter Hold }
    on Yard.reserve::UncertainCrash => { enter Hold }""")]),
        ('same','Remember a repeat with a Boolean instead of a two-case enum.',
         [('type Attempt = First | Last\n',''),('Sampling(Attempt)','Sampling(Bool)'),
          ('Sampling(First)','Sampling(false)'),('Sampling(attempt)','Sampling(repeated)'),
          (timeout,"""      if repeated {
        enter Hold
      } else {
        send Lab.test(lot, timeout: 3s)
        enter Sampling(true)
      }""")]),
        ('same','Forward the tested lot after proving equality on this branch.',
         [(reserve,reserve.replace('lot, bin,','sample.lot, bin,'))]),
        ('same','Count one space plus whole hundreds after the first kilogram.',
         [('(kg + 99) / 100','1 + (kg - 1) / 100')]),
    ]
    # Shuffle by a deterministic digest, independent of compiler results.
    order = sorted(range(len(entries)),key=lambda i:sha256(f'yard-493-{i}'.encode()).digest())
    assert len(set(order)) == len(entries) == 16
    variants = {}
    for pos, i in enumerate(order,1):
        role, desc, edits = entries[i]
        copy = source
        for before, after in edits:
            assert copy.count(before)==1, (desc,before)
            copy = copy.replace(before,after)
        variants[f'R{pos:02}']=(role,desc,copy)
    assert len(set([source]+[v[2] for v in variants.values()])) == len(entries)+1
    return variants
