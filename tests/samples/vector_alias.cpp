#include <iostream>
#include <vector>
using namespace std;

int increment(vector<int>& a) {
    a[0] += 1;
    return a[0];
}
void combine(vector<int>& left, vector<int>& right, const vector<int>& source) {
    left[0] = source[0];
    right[0] += left[0];
}
int main() {
    vector<int> data{1};
    const vector<int> seed{3};
    combine(data, data, seed);
    int answer = data[0] + increment(data);
    cout << data[0] << ' ' << answer << '\n';
}
