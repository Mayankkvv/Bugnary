#include <bits/stdc++.h>
using namespace std;

// Print the smallest of three scores for each case.
int main() {
    int t;
    cin >> t;
    while (t--) {
        vector<int> scores(3);
        cin >> scores[0] >> scores[1] >> scores[2];
        sort(scores.begin(), scores.end());
        int index = 1; // Bug: the minimum is at index 0.
        int answer = scores[index];
        cout << answer << endl;
    }
}
