import unittest

from tools.strava_routes import TRACK_POINTS, track_samples


class RouteSamplesTest(unittest.TestCase):
    def test_downsampling_preserves_alignment_and_finish(self):
        length = TRACK_POINTS * 2 + 5
        indices = list(range(length))
        samples = track_samples({
            "latlng": {"data": [[55, i / 100000] for i in indices]},
            "distance": {"data": indices}, "altitude": {"data": [1]},
            "time": {"data": [i * 3 for i in indices]},
        })
        self.assertEqual(len(samples), TRACK_POINTS)
        self.assertEqual([samples[0][2], samples[-1][2]], [0, length - 1])
        for _, lon, distance, altitude, elapsed in samples:
            self.assertEqual(round(lon * 100000), distance)
            self.assertIsNone(altitude)
            self.assertEqual(elapsed, distance * 3)
